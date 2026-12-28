import {businessDate} from './business-date';
import {calculateGst} from './gst';
import type {Extensions} from './extensions';
export const TODAY = businessDate();
export const money = (n:number) => new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2}).format(n);
export const shortMoney = (n:number) => n >= 100000 ? `₹${(n/100000).toFixed(2)}L` : `₹${Math.round(n).toLocaleString('en-IN')}`;
export const dateLabel = (d:string) => new Date(d+'T12:00:00').toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'});
export type Customer = {id:string;name:string;phone:string;email:string;address:string;gst:string;type:string;notes:string;creditLimit?:number;paymentTerms?:number;status?:string;details?:Record<string,string>;outstandingDue?:number;invoiceCount?:number;lastActivityDate?:string};
export type Product = {id:string;name:string;description?:string;category:string;brand:string;condition:'New'|'Used';model:string;hsn:string;cost:number;price:number;tax:number;stock:number;availableStock?:number;low:number;serials:string[];warranty:number;supplier:string;isSerialTracked?:boolean;status?:string};
export type Supplier = {id:string;name:string;phone:string;email:string;address:string;gst:string;terms:number;status?:string};
export type Line = {printAmountsPaise?:import('./gst').PrintAmountsPaise;invoiceDiscountBps?:number;invoiceLineDiscountPaise?:number;productId:string;name:string;description?:string;qty:number;rate:number;discount:number;tax:number;serials:string[];hsn:string;warranty:number;warrantyPhotos?:string[];isSerialTracked?:boolean;discountType?:'Percentage'|'Amount';lineType?:'Product'|'Service'|'Charge'|'ConsumedPart';partId?:string;purchaseId?:string;taxTreatment?:'Taxable'|'Exempt'|'NonGST';priceEntryMode?:'Inclusive'|'Exclusive';clientLineKey?:string;invoiceLineId?:string;sac?:string;serviceId?:string;serviceJobId?:string;lotId?:string;directCost?:number;directCostConfirmed?:boolean;stockAllocations?:Array<{lotId:string;quantity:number;serials?:string[]}>};
export type AddressSnapshot = {name:string;address:string;phone:string;state:string;stateCode?:string;postalCode:string};
export type Bill = {returnedAmount?:number;returnStatus?:'Partly returned'|'Fully returned';customerPrintBill?:Bill;isCustomerPrintCopy?:boolean;invoiceAdjustmentSummary?: import('./invoice-liability').InvoiceAdjustmentSummary;paymentStatus?:string;discountLabel?:string;invoiceDiscountBps?:number;invoiceDiscountPaise?:number;roundOff?:number;roundingPolicy?:import('./document-rounding').DocumentRoundingPolicy;id:string;customerId:string;date:string;due:string;kind:'Sale'|'Service'|'Quotation';category:'New goods'|'Used goods'|'Service';status:string;lines:Line[];inclusive:boolean;taxMode?:'Intra-state'|'Inter-state';placeOfSupply?:string;notes:string;profit:number|null;customerSnapshot?:Customer;shopSnapshot?:StateBase['settings'];templateId?:string;templateSnapshot?:any;billTo?:AddressSnapshot;shipTo?:AddressSnapshot;previewPaid?:number;paid?:number;dueAmount?:number;orderRef?:string;deliveryNote?:string;dispatch?:string;jobId?:string;enquiryId?:string;sourceId?:string;attachment?:string;promisedPaymentDate?:string;version?:number};
export type Purchase = {roundingPolicy?:import('./document-rounding').DocumentRoundingPolicy;roundOff?:number;id:string;supplierId:string;date:string;due:string;reference:string;status:string;receivedDate?:string;lines:Line[];inclusive:boolean;claimInputTaxCredit?:boolean;taxMode?:'Intra-state'|'Inter-state';placeOfSupply?:string;notes:string;purchaseNumber?:string;documentStatus?:string;billStatus?:string;receiptStatus?:string;paymentStatus?:string;total?:number;paid?:number;dueAmount?:number;version?:number;attachmentFileId?:string;supplierSnapshot?:Partial<Supplier>;promisedPaymentDate?:string};
export type Payment = {id:string;date:string;direction:'In'|'Out'|'Transfer';account:string;toAccount?:string;amount:number;purpose:string;reference:string;party:string;note:string;allocations?:{productId:string;amount:number}[]};
export type Job = {id:string;customerId:string;date:string;device:string;serial:string;problem:string;accessories:string[];condition:string;estimate:number;final:number;status:string;outcome:string;work:string;delivery:string;parts:{productId:string;qty:number}[];photos:string[]};
export type Enquiry = {customerSnapshot?:{name:string;phone?:string};version?:number;source?:string;id:string;customerId:string;date:string;category:string;requirement:string;budget:number;status:string;followUp:string;notes:string};
export type Reservation = {id:string;customerId:string;productId:string;qty:number;serials:string[];date:string;expires:string;status:string;notes:string;reservationNumber?:string;lotId?:string;remainingQuantity?:number;consumedQuantity?:number;releasedQuantity?:number;version?:number};
export type ReturnRecord = {id:string;type:'Customer'|'Supplier';reference:string;date:string;productId:string;qty:number;serials:string[];amount:number;reason:string;disposition:string;status:string;profit?:number|null};
export type Warranty = {id:string;customerId:string;productId:string;serial:string;invoiceId:string;start:string;end:string;coverage:string;status:string;notes:string;photos?:string[]};
export type Attachment = {id:string;customerId:string;name:string;date:string;url:string;note:string};
export type StateBase = {attachments:Attachment[];customers:Customer[];products:Product[];suppliers:Supplier[];bills:Bill[];purchases:Purchase[];payments:Payment[];jobs:Job[];enquiries:Enquiry[];reservations:Reservation[];returns:ReturnRecord[];warranties:Warranty[];movements:{id:string;date:string;productId:string;qty:number;reason:string;reference:string}[];closings:{date:string;expected:number;actual:number;note:string;status?:string;bankActuals?:Record<string,number>}[];audit:{id:string;action:string;detail:string}[];settings:{name:string;phone:string;email:string;address:string;gst:string;state?:string;stateCode?:string;postalCode?:string;bank:string;account:string;ifsc:string;declaration:string;logo:string};campaigns:{id:string;name:string;message:string;audience:string;status:string}[]};
export type State = StateBase & Extensions;
export const lineTotal=calculateGst;
export function invoiceDiscountSummary(bill: Bill) {
  return bill.lines.reduce((sum, line) => {
    const beforeItem = lineTotal({...line, discount: 0, invoiceDiscountBps: 0, invoiceLineDiscountPaise: 0}, bill.inclusive, bill.taxMode).base;
    const afterItem = lineTotal({...line, invoiceDiscountBps: 0, invoiceLineDiscountPaise: 0}, bill.inclusive, bill.taxMode).base;
    const final = lineTotal(line, bill.inclusive, bill.taxMode).base;
    sum.items += Math.round((beforeItem - afterItem) * 100);
    sum.invoice += Math.round((afterItem - final) * 100);
    return sum;
  }, {items: 0, invoice: 0});
}

export function totals(b:{roundOff?:number;lines:Line[];inclusive:boolean;taxMode?:'Intra-state'|'Inter-state'}){return b.lines.reduce((a,l)=>{const t=lineTotal(l,b.inclusive,b.taxMode);return {base:a.base+t.base,tax:a.tax+t.tax,total:a.total+t.total,cgst:a.cgst+t.cgst,sgst:a.sgst+t.sgst,igst:a.igst+t.igst};},{base:0,tax:0,total:b.roundOff || 0,cgst:0,sgst:0,igst:0});}
export const roundedTotal=(b:{lines:Line[];inclusive:boolean;total?:number})=>typeof b.total==='number'?b.total:Math.round(totals(b).total*100)/100;
export const uid=(prefix:string)=>`${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2,5).toUpperCase()}`;
export const activeReservation=(r:Reservation)=>r.status==='Active'&&r.expires>=businessDate();
export const reserved=(s:State,p:string)=>s.reservations.filter(r=>r.productId===p&&activeReservation(r)).reduce((a,r)=>a+r.qty,0);
export const available=(s:State,p:Product)=>p.stock-reserved(s,p.id);
export function paid(s:State,ref:string){const livePurchase=s.purchases.find(p=>p.id===ref&&typeof p.paid==='number');if(livePurchase)return livePurchase.paid||0;const liveBill=s.bills.find(b=>b.id===ref&&typeof b.paid==='number');if(liveBill)return liveBill.paid||0;return s.payments.filter(p=>p.reference===ref&&['Customer payment','Supplier payment','Customer refund','Supplier refund'].includes(p.purpose)).reduce((a,p)=>a+(['Customer refund','Supplier refund'].includes(p.purpose)?-p.amount:p.amount),0);}
export function credits(s:State,ref:string){return s.returns.filter(r=>r.reference===ref).reduce((a,r)=>a+r.amount,0);}
export function balance(s:State,b:Bill|Purchase){if('dueAmount' in b&&typeof b.dueAmount==='number')return Math.max(0,b.dueAmount);return Math.max(0,Math.round((roundedTotal(b)-credits(s,b.id)-paid(s,b.id))*100)/100);}
export const openingAccounts:Record<string,number>={'Cash':25000,'Bank account':240000};
export function accountBalance(s:State,account:string,until=businessDate()){return (openingAccounts[account]||0)+s.payments.filter(p=>p.date<=until).reduce((a,p)=>a+(p.account===account?(p.direction==='In'?p.amount:-p.amount):0)+(p.direction==='Transfer'&&p.toAccount===account?p.amount:0),0);}


