import {withRequestTimings, timeOperation, serverTiming} from './request-timing';
import {performance} from 'node:perf_hooks';
import 'server-only';
import {headers} from 'next/headers';
import {z} from 'zod';
import {AppError,database} from './db';
import {getAuth,authObjectId} from './better-auth';
import {digest,verifyPassword,Identity} from './security';
import {isAllowedOrigin, getTrustedOrigins} from './origins';
import {verifyPassword as verifyBetterAuthPassword} from 'better-auth/crypto';
import {randomUUID} from 'node:crypto';
import {readRequestText} from './request-body';

export {getTrustedOrigins};

export function checkOrigin(request:Request){
  const referringPage = request.headers.get('referer');
  if (referringPage) {
    try {
      const path = new URL(referringPage).pathname;
      if (path === '/demo' || path.startsWith('/demo/')) throw new AppError(403, 'Live company actions are unavailable from the demo workspace.');
    } catch (error) {if (error instanceof AppError) throw error;}
  }
  const origin = request.headers.get('origin');
  if (!origin || !isAllowedOrigin(origin)) {
    throw new AppError(403, 'Request origin is not allowed.');
  }
}

export async function verifyLoginPassword(identity: Identity, password: string): Promise<boolean> {
  if (!password || typeof password !== 'string' || password.length < 8 || password.length > 128) {
    return false;
  }
  const db = await database();
  const user = await db.collection<any>('authUsers').findOne({_id: authObjectId(identity.userId), verified: true, disabled: false});
  if (!user) return false;

  const account = await db.collection<any>('authAccounts').findOne({
    $or: [{userId: authObjectId(identity.userId)}, {userId: identity.userId}, {accountId: identity.userId}],
    providerId: 'credential',
  });
  if (!account?.password) return false;

  return verifyBetterAuthPassword({hash: account.password, password});
}

export async function assertStorageRateLimit(identity: Identity) {
  if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL && process.env.DISABLE_AUTH_RATE_LIMIT === 'true') return;
  const db = await database();
  const bucket = Math.floor(Date.now() / 900000); // 15 min window
  const attempt = await db.collection<any>('rateLimits').findOneAndUpdate(
    {_id: digest('storage:' + identity.userId) + ':' + bucket},
    {$inc: {count: 1}, $setOnInsert: {expiresAt: new Date((bucket + 2) * 900000)}},
    {upsert: true, returnDocument: 'after'}
  );
  if (!attempt || attempt.count > 5) {
    throw new AppError(429, 'Too many storage configuration attempts. Please wait 15 minutes before trying again.');
  }
}

export async function assertPrepareRateLimit(identity: Identity) {
  if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL && process.env.DISABLE_AUTH_RATE_LIMIT === 'true') return;
  const db = await database();
  const bucket = Math.floor(Date.now() / 60000); // 1 min window
  const attempt = await db.collection<any>('rateLimits').findOneAndUpdate(
    {_id: digest('prepare:' + identity.tenantId + ':' + identity.userId) + ':' + bucket},
    {$inc: {count: 1}, $setOnInsert: {expiresAt: new Date((bucket + 2) * 60000)}},
    {upsert: true, returnDocument: 'after'}
  );
  if (!attempt || attempt.count > 60) {
    throw new AppError(429, 'Too many upload preparation requests. Please wait a moment before trying again.');
  }
}
export async function jsonBody(request:Request,maxBytes=1048576){const raw=await readRequestText(request,maxBytes);try{return JSON.parse(raw);}catch{throw new AppError(400,'Invalid JSON.');}}
export async function forwardAuth(request:Request,path:string){try{checkOrigin(request);const auth=await getAuth();const url=new URL(request.url);url.pathname='/api/auth/'+path;const raw=await readRequestText(request);if(raw.trim()){try{JSON.parse(raw);}catch{throw new AppError(400,'Invalid JSON.');}}return auth.handler(new Request(url,{method:request.method,headers:request.headers,body:raw||undefined}));}catch(e){return endpoint(async()=>{throw e;});}}
export function requireIdentity(): Promise<Identity> {return timeOperation('auth', resolveIdentity);}
async function resolveIdentity(): Promise<Identity> {
  const requestHeaders = await headers();
  const referringPage = requestHeaders.get('referer');
  if (referringPage) {
    try {
      const path = new URL(referringPage).pathname;
      if (path === '/demo' || path.startsWith('/demo/')) throw new AppError(403, 'Live company APIs are unavailable from the demo workspace.');
    } catch (error) {if (error instanceof AppError) throw error;}
  }
  if (!requestHeaders.get('cookie')) throw new AppError(401, 'Login required.');

  const auth = await timeOperation('auth_init', getAuth);
  const value = await timeOperation('session', () => auth.api.getSession({headers: requestHeaders}));
  if (!value) throw new AppError(401, 'Session expired.');

  const db = await database();
  const userId = authObjectId(value.user.id);
  const sessionId = authObjectId(value.session.id);

  const account = await db.collection('authSessions').aggregate<{
    profitUntil?: Date; user?: {tenantId?: string}; tenant?: {_id: string};
  }>([
    {$match: {_id: sessionId, userId, expiresAt: {$gt: new Date()}}},
    {$lookup: {from: 'authUsers', localField: 'userId', foreignField: '_id',
      pipeline: [{$match: {verified: true, disabled: false}}, {$project: {tenantId: 1}}], as: 'users'}},
    {$set: {user: {$first: '$users'}}},
    {$lookup: {from: 'tenants', localField: 'user.tenantId', foreignField: '_id',
      pipeline: [{$match: {verified: true, disabled: false}}, {$project: {_id: 1}}], as: 'tenants'}},
    {$project: {profitUntil: 1, user: 1, tenant: {$first: '$tenants'}}},
  ]).next();

  if (!account) throw new AppError(401, 'Session expired.');
  if (!account.user?.tenantId) throw new AppError(403, 'Account approval required.');
  if (!account.tenant) throw new AppError(403, 'Company approval required.');

  return {
    userId: value.user.id,
    tenantId: account.user.tenantId,
    sessionId: value.session.id,
    profitUntil: account.profitUntil,
  };
}
export async function profile() {
  const identity = await requireIdentity(), db = await database();
  const [user, tenant, settings] = await Promise.all([
    db.collection<any>('authUsers').findOne({_id: authObjectId(identity.userId), tenantId: identity.tenantId},
      {projection: {name: 1, email: 1, invoiceCorrectionsAllowed: 1}}),
    db.collection<any>('tenants').findOne({_id: identity.tenantId}, {projection: {companyName: 1}}),
    db.collection<any>('companySettings').findOne({tenantId: identity.tenantId}),
  ]);
  return {
    tenantId: identity.tenantId, user: {name: user?.name, email: user?.email}, company: {name: tenant?.companyName},
    accessModel: 'SharedCompanyOperations',
    // Match the server correction gate exactly; profit unlock is independent.
    permissions: {invoiceCorrectionsAllowed: user?.invoiceCorrectionsAllowed === true},
    profitUnlocked: !!identity.profitUntil && identity.profitUntil > new Date(),
    profitUnlockedUntil: identity.profitUntil?.toISOString(),
    businessDataMode: settings?.demoImported ? 'demo-imported' : 'live',
  };
}
export async function unlockProfit(value:unknown){const identity=await requireIdentity();const input=z.object({password:z.string().min(1).max(128)}).strict().parse(value);const db=await database(),bucket=Math.floor(Date.now()/900000);const attempt=await db.collection<any>('rateLimits').findOneAndUpdate({_id:digest('profit:'+identity.userId)+':'+bucket},{$inc:{count:1},$setOnInsert:{expiresAt:new Date((bucket+2)*900000)}},{upsert:true,returnDocument:'after'});if(!attempt||attempt.count>5)throw new AppError(429,'Too many attempts. Try again in 15 minutes.');const user=await db.collection<any>('authUsers').findOne({_id:authObjectId(identity.userId),tenantId:identity.tenantId});if(!user?.profitPasswordHash||!await verifyPassword(input.password,user.profitPasswordHash))throw new AppError(403,'Profit password is incorrect.');const until=new Date(Date.now()+600000);await db.collection<any>('authSessions').updateOne({_id:authObjectId(identity.sessionId)},{$set:{profitUntil:until}});return {unlockedUntil:until.toISOString()};}
export async function requireProfit(){const identity=await requireIdentity();if(!identity.profitUntil||identity.profitUntil<=new Date())throw new AppError(403,'Unlock profit access first.');return identity;}
export async function relockProfit(){const identity=await requireIdentity();const db=await database();await db.collection<any>('authSessions').updateOne({_id:authObjectId(identity.sessionId)},{$unset:{profitUntil:''}});return {success:true,profitUnlocked:false};}
export async function endpoint(action: () => Promise<unknown>) {
 return withRequestTimings(async () => {
  const timingStart = performance.now();
  const requestId = randomUUID();
  const responseHeaders = () => ({'Cache-Control': 'no-store', 'X-Request-ID': requestId, 'Server-Timing': serverTiming(timingStart)});
  try {
    const result = await action();
    return Response.json(result, {headers: responseHeaders()});
  } catch (error: unknown) {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      const field = issue?.path.map(String).join('.');
      return Response.json({error: issue ? `${field ? field + ': ' : ''}${issue.message}` : 'Please check the form fields.', requestId},
        {status: 400, headers: responseHeaders()});
    }
    if (error instanceof AppError && error.status >= 400 && error.status < 500) {
      return Response.json({error: error.message, requestId}, {status: error.status, headers: responseHeaders()});
    }
    // Log a category and reference without copying database URLs or user data.
    const name = error instanceof Error ? error.name : 'UnknownError';
    const code = typeof (error as {code?: unknown})?.code === 'number' ? (error as {code: number}).code : undefined;
    console.error('[API_ENDPOINT_ERROR]', {requestId, name, code});
    return Response.json({error: 'The service is temporarily unavailable. Please retry.', requestId},
      {status: 503, headers: responseHeaders()});
  }
 });
}
