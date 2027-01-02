import {createRequire} from 'node:module';
import {readFileSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('..',import.meta.url)), require=createRequire(path.join(root,'package.json'));
const {MongoClient}=require('mongodb'), {EJSON}=require('bson'), {transformSync}=require('next/dist/build/swc');
const args=process.argv.slice(2), option=name=>args[args.indexOf(name)+1];
for(const key of ['--tenant','--email','--db'])if(!args.includes(key)||!option(key))throw new Error('Provide --tenant, --email and --db. Default is a read-only plan.');
const tenantId=option('--tenant'),email=option('--email'),apply=args.includes('--apply');
const correctionId=`SERVICE-JOBS-20270102-${tenantId}`;
const ids=['JOB-MYCKDAN6-KU4','JOB-MYCTBAAD-J66','JOB-MYCVPYID-5VG','JOB-MYE0MQKO-I1G','JOB-MYE1SR7W-7LG','JOB-MYE1Z6V2-10I','JOB-MYE3MQ7G-EFB','JOB-MYE7FS22-VJR'];
const mapping=ids.map((jobId,index)=>({jobId,from:`JOB-2027-${String(index+1).padStart(4,'0')}`,to:`JOB-26-27-${2304+index}`}));
const cache=new Map();function load(file){file=path.resolve(root,file);if(!path.extname(file))file+='.ts';if(cache.has(file))return cache.get(file).exports;const module={exports:{}};cache.set(file,module);
 const code=transformSync(readFileSync(file,'utf8'),{filename:file,jsc:{parser:{syntax:'typescript'},target:'es2022'},module:{type:'commonjs'}}).code;
 vm.runInNewContext(code,{Date,module,exports:module.exports,process,console,Buffer,URL,Request,Response,setTimeout,clearTimeout,structuredClone,globalThis,require(name){if(name==='server-only')return{};if(name.startsWith('@/'))return load(name.slice(2));if(name.startsWith('.'))return load(path.resolve(path.dirname(file),name));return require(name);}}, {filename:file});return module.exports;}
function withoutNumberMetadata(job){const copy={...job};for(const key of ['jobNumber','jobNumberHistory','version','updatedAt','updatedBy'])delete copy[key];return EJSON.stringify(copy);}
function normalizedReferences(documents){let value=EJSON.stringify(documents);for(const row of mapping)for(const number of [row.from,row.to])value=value.replaceAll(JSON.stringify(number),'"<job-number>"');return value;}
const names=['serviceJobs','serviceJobNumberSeries','invoices','quotations','stockMovements','serialUnits','warranties','idempotencyOperations','enquiries','customerReturns','dailyClosings','tenantAccountBalances','customerReceipts','customerAllocations','customerAdvances','customerRefunds','accountMovements','stockLots'];
const client=new MongoClient(process.env.MONGODB_URI,{serverSelectionTimeoutMS:10000});
try{
 await client.connect();globalThis.itechMongo=Promise.resolve(client);const db=client.db(process.env.MONGODB_DB||'itech_dev');assert.equal(db.databaseName,option('--db'));
 const actor=await db.collection('authUsers').findOne({tenantId,email});assert.ok(actor?.verified&&!actor.disabled,'An active company account is required.');
 const previous=await db.collection('serviceJobNumberCorrections').findOne({_id:correctionId,tenantId});
 if(previous){for(const row of mapping)assert.equal((await db.collection('serviceJobs').findOne({_id:row.jobId,tenantId}))?.jobNumber,row.to);console.log(JSON.stringify({alreadyApplied:true,mapping}));}
 else{
  const jobs=[];for(const row of mapping){const job=await db.collection('serviceJobs').findOne({_id:row.jobId,tenantId});assert.equal(job?.jobNumber,row.from,'Original job number differs. Nothing changed.');jobs.push(job);}
  const changes=mapping.map((row,index)=>({...row,expectedVersion:jobs[index].version}));
  assert.equal(await db.collection('serviceJobs').countDocuments({tenantId,_id:{$nin:ids},$or:[{jobNumber:{$in:mapping.flatMap(row=>[row.from,row.to])}},{'jobNumberHistory.from':{$in:mapping.flatMap(row=>[row.from,row.to])}}]}),0,'A number is already used by another job.');
  console.log(JSON.stringify({mode:apply?'apply':'read-only plan',database:db.databaseName,changes,nextJobNumber:'JOB-26-27-2312',financialChanges:false},null,2));
  if(apply){
   if(!args.includes('--backup-dir'))throw new Error('Provide --backup-dir outside the source repository.');const directory=path.resolve(option('--backup-dir'));
   if(directory===root||directory.startsWith(root+path.sep))throw new Error('Backup must stay outside the source repository.');mkdirSync(directory,{recursive:true});
   const documents={};for(const name of names)documents[name]=await db.collection(name).find({tenantId}).toArray();
   const backupPath=path.join(directory,'before-job-number-correction.ejson');writeFileSync(backupPath,EJSON.stringify({tenantId,database:db.databaseName,createdAt:new Date(),changes,documents},null,2,{relaxed:false}),{flag:'wx'});
   const session=client.startSession();let result;try{result=await session.withTransaction(()=>load('server/service-job-number-correction.ts').correctServiceJobNumbers(db,{tenantId,userId:actor._id.toString(),sessionId:'owner-job-number-correction'},session,{correctionId,changes,prefix:'JOB-26-27',next:2312}));}finally{await session.endSession();}
   for(let i=0;i<changes.length;i++){const after=await db.collection('serviceJobs').findOne({_id:changes[i].jobId,tenantId});assert.equal(after.jobNumber,changes[i].to);assert.equal(withoutNumberMetadata(after),withoutNumberMetadata(jobs[i]));}
   for(const name of ['dailyClosings','tenantAccountBalances','customerReceipts','customerAllocations','customerAdvances','customerRefunds','accountMovements','stockLots'])assert.equal(EJSON.stringify(await db.collection(name).find({tenantId}).toArray()),EJSON.stringify(documents[name]),name+' changed unexpectedly.');
   for(const name of ['invoices','quotations','stockMovements','serialUnits','warranties','idempotencyOperations','enquiries','customerReturns'])assert.equal(normalizedReferences(await db.collection(name).find({tenantId}).toArray()),normalizedReferences(documents[name]),name+' changed beyond copied job number references.');
   const receipt={applied:true,result,jobDetailsVerified:true,financialRecordsVerified:true,backupPath};writeFileSync(path.join(directory,'verified-result.json'),JSON.stringify(receipt,null,2),{flag:'wx'});console.log(JSON.stringify(receipt,null,2));
  }
 }
}finally{await client.close();}
