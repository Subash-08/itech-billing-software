import {MongoClient} from 'mongodb';
import {randomUUID} from 'node:crypto';

// Intentionally does not load .env.local. The operator must select the database.
const [email, choice, confirmation] = process.argv.slice(2);
if (!email || !['allow', 'deny'].includes(choice) || confirmation !== '--confirm' ||
    !process.env.MONGODB_URI || !process.env.MONGODB_DB) {
  throw new Error('Set MONGODB_URI and MONGODB_DB explicitly, then run: node scripts/invoice-correction-permission.mjs email@example.com allow|deny --confirm');
}
const client = await MongoClient.connect(process.env.MONGODB_URI);
try {
  const db = client.db(process.env.MONGODB_DB);
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const user = await db.collection('authUsers').findOne({email: email.trim().toLowerCase(), verified: true, disabled: false}, {session});
      if (!user?.tenantId) throw new Error('An approved, enabled account is required.');
      const tenant = await db.collection('tenants').findOne({_id: user.tenantId, verified: true, disabled: false}, {session});
      if (!tenant) throw new Error('An approved, enabled company is required.');
      await db.collection('authUsers').updateOne({_id: user._id, tenantId: user.tenantId},
        {$set: {invoiceCorrectionsAllowed: choice === 'allow'}}, {session});
      await db.collection('auditHistory').insertOne({_id: randomUUID(), tenantId: user.tenantId,
        action: 'Invoice correction permission changed', entityType: 'user', entityId: String(user._id),
        performedBy: 'operator-cli', timestamp: new Date(), detail: `${choice} invoice corrections for ${user.email}`}, {session});
    });
  } finally {await session.endSession();}
  console.log(`Invoice corrections: ${choice}. Database: ${process.env.MONGODB_DB}`);
} finally {await client.close();}
