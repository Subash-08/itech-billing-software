import type {Payment} from './domain';

export function demoPaymentTotals(payments: Payment[], purposes: string[], direction: 'In' | 'Out') {
  let cashPaise = 0;
  let bankPaise = 0;
  for (const payment of payments) {
    if (payment.direction !== direction || !purposes.includes(payment.purpose)) continue;
    const amount = Math.round(payment.amount * 100);
    if (payment.account === 'Cash') cashPaise += amount;
    else bankPaise += amount;
  }
  return {cashPaise, bankPaise, totalPaise: cashPaise + bankPaise};
}
