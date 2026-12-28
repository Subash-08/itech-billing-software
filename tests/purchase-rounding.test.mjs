import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve, dirname} from 'node:path';
const require = createRequire(import.meta.url);
const {transformSync} = require('next/dist/build/swc');
const cache = new Map();
function load(path) {
  path = resolve(path);
  if (cache.has(path)) return cache.get(path).exports;
  const module = {exports: {}}; cache.set(path, module);
  const code = transformSync(readFileSync(path, 'utf8'), {filename: path, jsc: {parser: {syntax: 'typescript'}, target: 'es2022'}, module: {type: 'commonjs'}}).code;
  new Function('require', 'module', 'exports', code)(id => id.startsWith('.') ? load(resolve(dirname(path), `${id}.ts`)) : require(id), module, module.exports);
  return module.exports;
}
const {applyPurchaseRounding, calculatePurchaseDocumentTotals, prorateLineReturnValuation} = load('server/purchase-schema.ts');
const makeLine = (base, tax) => ({taxableBasePaise: base, taxAmountPaise: tax, totalPaise: base + tax, remainingDuePaise: base + tax});

test('new purchase liability rounds independently of mixed GST and stock values', () => {
  for (const values of [[10001,1800,2000,100], [10040,0,0,0], [10050,0,0,0], [10,0,30,0]]) {
    const lines = [makeLine(values[0],values[1]),makeLine(values[2],values[3])];
    const original = structuredClone(lines);
    const rounding = applyPurchaseRounding(lines);
    const totals = calculatePurchaseDocumentTotals(lines);
    assert.equal(totals.totalPaise % 100, 0);
    assert.equal(totals.totalPaise, original.reduce((sum,l)=>sum+l.totalPaise,0)+rounding.roundOffPaise);
    assert.equal(lines.reduce((sum,l)=>sum+l.remainingDuePaise,0),totals.duePaise);
    lines.forEach((line,i)=> {
      assert.equal(line.taxableBasePaise,original[i].taxableBasePaise);
      assert.equal(line.taxAmountPaise,original[i].taxAmountPaise);
      assert.equal(line.totalPaise,original[i].totalPaise);
      assert.ok(line.remainingDuePaise>=0);
    });
    const payment = Math.min(50,lines[0].remainingDuePaise);
    lines[0].allocatedPaidPaise=payment; lines[0].remainingDuePaise-=payment;
    assert.equal(calculatePurchaseDocumentTotals(lines).duePaise,totals.duePaise-payment);
  }
});
test('legacy unmarked lines retain exact paise totals',()=> {
  assert.equal(calculatePurchaseDocumentTotals([makeLine(10001,1800)]).totalPaise,11801);
});
test('split returns conserve rounded liability and explicit remainder without changing GST',()=> {
  for(const gross of [11801,11850]) {
    const lines=[makeLine(gross-1800,1800)]; applyPurchaseRounding(lines);
    const liability=lines[0].remainingDuePaise;
    const returns=Array.from({length:3},(_,i)=>prorateLineReturnValuation({quantityReturned:1,lineOrderedQty:3,previouslyReturnedQty:i,lineTaxableBasePaise:gross-1800,lineCgstPaise:900,lineSgstPaise:900,lineIgstPaise:0,lineTotalPaise:liability,unitCostPaise:1,taxBasisPoints:1800}));
    assert.equal(returns.reduce((sum,r)=>sum+r.totalReturnCreditPaise,0),liability);
    assert.equal(returns.reduce((sum,r)=>sum+r.taxableBasePaise,0),gross-1800);
    assert.equal(returns.reduce((sum,r)=>sum+(r.roundingRemainderPaise||0),0),liability-gross);
  }
});
