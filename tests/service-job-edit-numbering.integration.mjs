import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('..',import.meta.url)),require=createRequire(path.join(root,'package.json'));
const {MongoClient,ObjectId}=require('mongodb'),{transformSync}=require('next/dist/build/swc');
process.env.MONGODB_URI='mongodb://127.0.0.1:27029/?replicaSet=correction-test';process.env.MONGODB_DB='itech_service_job_edit_test';process.env.MONGODB_FALLBACK_URI='';
const cache=new Map();function load(file){file=path.resolve(root,file);if(!path.extname(file))file+='.ts';if(cache.has(file))return cache.get(file).exports;const module={exports:{}};cache.set(file,module);const code=transformSync(readFileSync(file,'utf8'),{filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
 vm.runInNewContext(code,{Date,module,exports:module.exports,process,console,Buffer,URL,Request,Response,setTimeout,clearTimeout,structuredClone,globalThis,require(name){if(name==='server-only')return{};if(name.startsWith('@/'))return load(name.slice(2));if(name.startsWith('.'))return load(path.resolve(path.dirname(file),name));return require(name);}}, {filename:file});return module.exports;}
const client=await MongoClient.connect(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000});globalThis.itechMongo=Promise.resolve(client);const db=client.db(process.env.MONGODB_DB);assert.equal(db.databaseName,'itech_service_job_edit_test');
const identity={tenantId:'JOB-TEST',userId:'owner',sessionId:'local'},tenantId=identity.tenantId;
const jobs=load('server/service-job-service.ts'),{correctServiceJobNumbers}=load('server/service-job-number-correction.ts'),{allocateServiceJobNumber}=load('server/service-job-numbering.ts');
let checks=0;async function check(name,fn){await fn();checks++;console.log('PASS',name);}async function tx(fn){const session=client.startSession();try{return await session.withTransaction(()=>fn(session));}finally{await session.endSession();}}
const base={tenantId,customerId:'CUSTOMER',customerSnapshot:{name:'Test buyer'},device:{type:'Laptop',brand:'HP',model:'Old model',serialNumber:'SERIAL-1',conditionNotes:'Good',accessories:'Charger',photos:[]},reportedProblem:'No display',diagnosticNotes:'',status:'Received',estimate:{estimatedCostPaise:50000,status:'Approved',revisionHistory:[{revision:1,estimatedCostPaise:50000,status:'Approved'}]},parts:[],version:1,createdAt:new Date('2027-01-01'),createdBy:'owner',updatedAt:new Date(),updatedBy:'owner'};
const changes=Array.from({length:8},(_,i)=>({jobId:'J'+(i+1),from:'JOB-2027-'+String(i+1).padStart(4,'0'),to:'JOB-26-27-'+(2304+i),expectedVersion:1}));
const input={correctionId:'JOB-CORRECTION',changes,prefix:'JOB-26-27',next:2312};
function invariant(job){const value={...job};for(const key of ['jobNumber','jobNumberHistory','version','updatedAt','updatedBy'])delete value[key];return JSON.stringify(value);}
try{
 for(const collection of await db.listCollections().toArray())await db.collection(collection.name).deleteMany({tenantId});
 await db.collection('companySettings').insertOne({_id:'SET',tenantId,name:'Test shop',phone:'9999999999',address:'Test address',state:'Tamil Nadu',stateCode:'33',postalCode:'636001',phase3Migration:{status:'Completed',version:2}});
 await db.collection('openingSetups').insertOne({_id:'OPEN',tenantId,status:'Finalized',cutoffDate:'2026-12-31',openingCashPaise:0,openingBankPaise:0});
 await db.collection('tenantAccountBalances').insertMany(['Cash','Bank'].map(account=>({_id:account,tenantId,account,balancePaise:0,version:1})));
 await db.collection('customers').insertOne({_id:'CUSTOMER',tenantId,name:'Test buyer',status:'Active'});
 await db.collection('serviceJobs').insertMany(changes.map((row,i)=>({...structuredClone(base),_id:row.jobId,jobNumber:row.from,status:i<3?'Delivered':'Received',...(i===0?{invoiceId:'BILL'}:{})})));
 await db.collection('serviceJobs').insertOne({...structuredClone(base),_id:'EDIT',jobNumber:'EDIT-1',invoiceId:'BILL'});
 await db.collection('invoices').insertOne({_id:'BILL',tenantId,invoiceNumber:'SRV-26-27-2304',serviceJobId:'J1',totalPaise:50000,taxPaise:0,duePaise:0,issuedSnapshot:{sourceReference:changes[0].from,totalPaise:50000,device:{model:'Old model'}}});
 await db.collection('stockMovements').insertOne({_id:'MOVE',tenantId,reference:changes[0].from,qty:-1,serials:['SERIAL-1'],createdAt:new Date('2027-01-01')});
 await db.collection('serialUnits').insertOne({_id:new ObjectId(),tenantId,status:'ConsumedInService',serviceJobId:'J1',serialNumber:'SERIAL-1'});
 await db.collection('idempotencyOperations').insertOne({_id:'CACHE',tenantId,result:{jobNumber:changes[0].from,createdAt:new Date('2027-01-01')}});
 await db.collection('dailyClosings').insertOne({_id:'CLOSED',tenantId,date:'2027-01-01',status:'Closed',snapshot:{salesTotalPaise:50000,bankClosingPaise:100000}});
 const billBefore=await db.collection('invoices').findOne({_id:'BILL'}),closingBefore=await db.collection('dailyClosings').findOne({_id:'CLOSED'});
 await check('open job saves model, serial, type, problem, condition and estimate in one versioned update',async()=>{
  await jobs.updateServiceJobStatus(db,identity,'EDIT',{status:'Received',expectedVersion:1,brand:'Dell',deviceType:'Desktop',model:'Correct model',serialNumber:'SERIAL-NEW',conditionNotes:'Lid scratch',reportedProblem:'Battery fault',estimatedCostPaise:60000,accessories:'Cable',photos:[]});
  const after=await db.collection('serviceJobs').findOne({_id:'EDIT'});assert.equal(after.device.model,'Correct model');assert.equal(after.device.brand,'Dell');assert.equal(after.device.type,'Desktop');assert.equal(after.device.serialNumber,'SERIAL-NEW');assert.equal(after.device.conditionNotes,'Lid scratch');assert.equal(after.reportedProblem,'Battery fault');assert.equal(after.estimate.estimatedCostPaise,60000);assert.equal(after.estimate.status,'Pending');assert.equal(after.estimate.revisionHistory.length,2);assert.equal(after.version,2);assert.deepEqual(await db.collection('invoices').findOne({_id:'BILL'}),billBefore);
  const audit=await db.collection('auditHistory').findOne({tenantId,entityId:'EDIT'});assert.equal(audit.before.device.model,'Old model');assert.equal(audit.after.device.model,'Correct model');
 });
 await check('stale versions, invalid amounts and model validation do not change the job',async()=>{
  await assert.rejects(()=>jobs.updateServiceJobStatus(db,identity,'EDIT',{status:'Received',expectedVersion:1,model:'Lost update'}),/another session/);
  for(const estimatedCostPaise of [-1,NaN,Infinity,1.25])await assert.rejects(()=>jobs.updateServiceJobStatus(db,identity,'EDIT',{status:'Received',expectedVersion:2,estimatedCostPaise}));
  await assert.rejects(()=>jobs.updateServiceJobStatus(db,identity,'EDIT',{status:'Received',expectedVersion:2,model:' '}));assert.equal((await db.collection('serviceJobs').findOne({_id:'EDIT'})).version,2);
 });
 await check('finished jobs reject edits, reopening and the alternate estimate endpoint',async()=>{
  await assert.rejects(()=>jobs.updateServiceJobStatus(db,identity,'J1',{status:'Delivered',expectedVersion:1,model:'Changed',photos:[]}),/finished/);
  await assert.rejects(()=>jobs.updateServiceJobStatus(db,identity,'J1',{status:'Received',expectedVersion:1}),/finished/);
  await assert.rejects(()=>jobs.updateEstimate(db,identity,'J1',{estimatedCostPaise:100,status:'Pending',expectedVersion:1}),/finished/);
  await jobs.updateServiceJobStatus(db,identity,'J1',{status:'Delivered',expectedVersion:1,photos:[]});changes[0].expectedVersion=2;
 });
 await check('number collision and stale version block all number changes',async()=>{
  await db.collection('serviceJobs').insertOne({...structuredClone(base),_id:'CONFLICT',jobNumber:changes[0].to});await assert.rejects(()=>tx(s=>correctServiceJobNumbers(db,identity,s,input)),/another job/);await db.collection('serviceJobs').deleteOne({_id:'CONFLICT'});
  await assert.rejects(()=>tx(s=>correctServiceJobNumbers(db,identity,s,{...input,changes:changes.map((r,i)=>i===1?{...r,expectedVersion:99}:r)})),/changed/);assert.equal((await db.collection('serviceJobs').findOne({_id:'J1'})).jobNumber,changes[0].from);
 });
 const originals=await db.collection('serviceJobs').find({_id:{$in:changes.map(row=>row.jobId)}}).toArray();
 await check('late archive failure rolls back every copied reference, number and counter',async()=>{
  const original=db.collection.bind(db);db.collection=name=>{const collection=original(name);if(name==='serviceJobNumberCorrections')collection.insertOne=async()=>{throw new Error('Simulated archive failure');};return collection;};
  try{await assert.rejects(()=>tx(s=>correctServiceJobNumbers(db,identity,s,input)),/Simulated archive failure/);}finally{db.collection=original;}
  assert.equal((await db.collection('serviceJobs').findOne({_id:'J1'})).jobNumber,changes[0].from);assert.equal(await db.collection('serviceJobNumberSeries').countDocuments({tenantId}),0);assert.deepEqual(await db.collection('invoices').findOne({_id:'BILL'}),billBefore);
 });
 await check('eight job numbers and copied references change without altering amounts, stock, IDs or closed days',async()=>{
  await tx(s=>correctServiceJobNumbers(db,identity,s,input));for(const row of changes){const after=await db.collection('serviceJobs').findOne({_id:row.jobId});assert.equal(after.jobNumber,row.to);assert.equal(invariant(after),invariant(originals.find(job=>job._id===row.jobId)));}
  const bill=await db.collection('invoices').findOne({_id:'BILL'});assert.equal(bill.invoiceNumber,billBefore.invoiceNumber);assert.equal(bill.totalPaise,billBefore.totalPaise);assert.equal(bill.issuedSnapshot.sourceReference,changes[0].to);assert.equal(bill.serviceJobId,'J1');assert.equal(bill.issuedSnapshot.device.model,'Old model');assert.deepEqual(await db.collection('dailyClosings').findOne({_id:'CLOSED'}),closingBefore);
  const movement=await db.collection('stockMovements').findOne({_id:'MOVE'});assert.equal(movement.reference,changes[0].to);assert.equal(movement.qty,-1);assert.ok(movement.createdAt instanceof Date);const serial=await db.collection('serialUnits').findOne({tenantId});assert.ok(serial._id instanceof ObjectId);assert.equal(serial.status,'ConsumedInService');assert.equal((await db.collection('serviceJobNumberCorrections').findOne({tenantId})).originals.length,8);
 });
 await check('repeat correction is idempotent and configured sequence allocates 2312 then 2313',async()=>{
  assert.equal((await tx(s=>correctServiceJobNumbers(db,identity,s,input))).alreadyApplied,true);
  assert.equal(await tx(s=>allocateServiceJobNumber(db,tenantId,s)),'JOB-26-27-2312');assert.equal(await tx(s=>allocateServiceJobNumber(db,tenantId,s)),'JOB-26-27-2313');
 });
 await check('failed duplicate allocation does not consume a sequence; foreign tenants remain separate',async()=>{
  await db.collection('serviceJobs').insertOne({...structuredClone(base),_id:'BLOCK',jobNumber:'JOB-26-27-2314'});await assert.rejects(()=>tx(s=>allocateServiceJobNumber(db,tenantId,s)),/already used/);assert.equal((await db.collection('serviceJobNumberSeries').findOne({tenantId})).lastSequence,2313);
  assert.ok((await tx(s=>allocateServiceJobNumber(db,'OTHER-TENANT',s))).startsWith('JOB-'+new Date().getFullYear()+'-'));
 });
 await check('real intake uses the configured sequence and duplicate submission creates only one job',async()=>{
  await db.collection('serviceJobs').deleteOne({_id:'BLOCK'});
  const raw={customerId:'CUSTOMER',device:{type:'Laptop',brand:'HP',model:'New intake'},reportedProblem:'Battery fault',initialEstimatePaise:50000,idempotencyKey:'test-intake-idempotence'};
  const created=await jobs.createServiceJob(db,identity,raw);assert.equal(created.jobNumber,'JOB-26-27-2314');assert.equal(created.estimate.estimatedCostPaise,50000);
  const repeated=await jobs.createServiceJob(db,identity,raw);assert.equal(repeated._id,created._id);assert.equal((await db.collection('serviceJobNumberSeries').findOne({tenantId})).lastSequence,2314);
  assert.equal((await jobs.getServiceJob(db,identity,changes[0].from))._id,'J1');
 });
 console.log(JSON.stringify({checks,scope:'Isolated local MongoDB only; no live mutations'}));
}finally{await client.close();}
