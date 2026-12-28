import {effectiveInvoiceTotalPaise, invoicePaymentStatus} from './invoice-liability';
import {invoiceSettlementPresentation} from './invoice-settlement';
export function customerProfileFinancials(invoices: any[], returns: any[], receipts: any[], advances: any[], openings: any[], refunds: any[] = []) {
  const validReturns = returns.filter(row => !row.isReversed && !['Cancelled','Reversed'].includes(row.status));
  const returnCreditsByInvoice = new Map<string, number>();
  for (const row of validReturns) returnCreditsByInvoice.set(row.invoiceId, (returnCreditsByInvoice.get(row.invoiceId) || 0) + (row.refundPaise ?? row.totalRefundPaise ?? 0));
  const contributions = {newGoodsTotalPaise:0, usedGoodsTotalPaise:0, serviceTotalPaise:0, newGoodsInvoiceCount:0, usedGoodsInvoiceCount:0, serviceInvoiceCount:0};
  let totalSalesPaise=0, originalBilledPaise=0, invoiceAdjustmentsPaise=0, outstandingInvoiceDuePaise=0;
  const invoiceRows = invoices.map(inv => {
    const settlement = invoiceSettlementPresentation(inv);
    const originalTotalPaise=inv.originalTotalPaise ?? inv.totalPaise ?? 0;
    const effectiveTotalPaise=settlement.isCancelled ? 0 : effectiveInvoiceTotalPaise(inv);
    const returnCreditPaise=returnCreditsByInvoice.get(inv._id) || 0;
    const netInvoicePaise=settlement.isCancelled ? 0 : Math.max(0,effectiveTotalPaise-returnCreditPaise);
    originalBilledPaise+=originalTotalPaise;invoiceAdjustmentsPaise+=inv.adjustmentTotalPaise || 0;totalSalesPaise+=effectiveTotalPaise;
    if (!settlement.isCancelled) {
      outstandingInvoiceDuePaise+=inv.duePaise || 0;
      if(inv.businessCategory==='UsedGoods'){contributions.usedGoodsTotalPaise+=netInvoicePaise;contributions.usedGoodsInvoiceCount++;}
      else if(inv.businessCategory==='Service'||inv.invoiceKind==='Service'){contributions.serviceTotalPaise+=netInvoicePaise;contributions.serviceInvoiceCount++;}
      else {contributions.newGoodsTotalPaise+=netInvoicePaise;contributions.newGoodsInvoiceCount++;}
    }
    return {_id:inv._id,invoiceNumber:inv.invoiceNumber || inv.archivedInvoiceNumber || inv._id,invoiceDate:inv.invoiceDate,invoiceKind:inv.invoiceKind || 'Sale',businessCategory:inv.businessCategory || 'NewGoods',status:settlement.isCancelled?'Cancelled':inv.status,paymentStatus:invoicePaymentStatus(inv),...settlement,totalPaise:inv.totalPaise || 0,originalTotalPaise,effectiveTotalPaise,returnCreditPaise,adjustmentTotalPaise:inv.adjustmentTotalPaise || 0,netInvoicePaise,duePaise:settlement.isCancelled?0:inv.duePaise || 0};
  });
  const openingDuePaise=openings.filter(row=>!['Settled','Cancelled','Reversed'].includes(row.status)).reduce((sum,row)=>sum+(row.remainingAmountPaise ?? row.remainingDuePaise ?? row.originalAmountPaise ?? 0),0);
  const totalReturnsPaise=validReturns.reduce((sum,row)=>sum+(row.refundPaise ?? row.totalRefundPaise ?? 0),0);
  const totalCollectionsPaise=receipts.filter(row=>!row.isReversed).reduce((sum,row)=>sum+(row.totalAmountPaise || 0),0);
  const totalRefundsPaise=refunds.filter(row=>!row.isReversed).reduce((sum,row)=>sum+(row.amountPaise || 0),0);
  const availableAdvancesPaise=advances.filter(row=>['Available','PartlyConsumed'].includes(row.status)).reduce((sum,row)=>sum+Math.max(0,row.remainingAmountPaise || 0),0);
  return {invoiceRows,returnCreditsByInvoice,contributions,summary:{totalSalesPaise,originalBilledPaise,invoiceAdjustmentsPaise,totalReturnsPaise,netSalesPaise:invoiceRows.reduce((sum,row)=>sum+row.netInvoicePaise,0),totalCollectionsPaise,totalRefundsPaise,netCollectionsPaise:totalCollectionsPaise-totalRefundsPaise,outstandingDuePaise:outstandingInvoiceDuePaise+openingDuePaise,openingDuePaise,availableAdvancesPaise}};
}
