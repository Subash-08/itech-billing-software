export type ReceiptComponent = {account: 'Cash' | 'Bank'; method: 'Cash' | 'UPI' | 'BankTransfer' | 'Card'; amountPaise: number; reference?: string};

export function receiptAccountChange(components: ReceiptComponent[], index: number, account: ReceiptComponent['account'], method: ReceiptComponent['method']) {
  if (!Number.isInteger(index) || index < 0 || !components[index]) throw new Error('Choose an existing payment component.');
  if ((account === 'Cash') !== (method === 'Cash')) throw new Error('Choose Cash for cash receipts, or UPI, bank transfer or card for Bank.');
  const old = components[index];
  if (!Number.isSafeInteger(old.amountPaise) || old.amountPaise <= 0) throw new Error('Receipt amount is invalid.');
  if (old.account === account && old.method === method) throw new Error('Choose a different account or payment method.');
  return {
    components: components.map((component, i) => i === index ? {...component, account, method} : component),
    movements: old.account === account ? [] : [
      {account: old.account, qty: -old.amountPaise}, {account, qty: old.amountPaise},
    ],
  };
}
