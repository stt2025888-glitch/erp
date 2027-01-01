import { bankEntrySchema, fitsAmount, hasScale } from '@erp/shared';
import { writeAudit, type Actor } from '../audit.js';
import type { Tx } from '../db.js';
import { D, dayOf, toDate } from '../decimal.js';
import { AppError, conflict, fieldError, parse } from '../errors.js';
import type { BankEntry } from '../generated/prisma/client.js';
import { nextCode } from '../numbering.js';
import { findRate } from '../rates.js';
import { checkOpenDate } from '../stock/ledger.js';
import { lockBaseCurrency } from '../system/company.js';

/** 记一笔银行进出,必须在事务里调用 */
export async function addEntry(tx: Tx, actor: Actor, id: string, body: unknown) {
  const input = parse(bankEntrySchema, body);
  // 期初余额可以早于锁账日期:它不影响利润
  if (input.kind !== 'OPENING') await checkOpenDate(tx, input.date);
  await lockBaseCurrency(tx);
  const company = await tx.company.findUniqueOrThrow({ where: { id: 1 }, include: { baseCurrency: true } });
  const accountOf = async (accountId: string, field: string) => {
    const account = await tx.companyBankAccount.findUnique({ where: { id: accountId }, include: { currency: true } });
    if (!account) throw fieldError(field, 'reference');
    return account;
  };
  const account = await accountOf(input.accountId, 'accountId');
  if (!hasScale(input.amount, account.currency.decimals)) throw fieldError('amount', 'scale');
  const fee = input.kind === 'TRANSFER' ? input.bankFee : '0';
  if (!hasScale(fee, account.currency.decimals)) throw fieldError('bankFee', 'scale');
  const to = input.kind === 'TRANSFER' ? await accountOf(input.toAccountId!, 'toAccountId') : null;
  const same = to?.currencyCode === account.currencyCode;
  if (to && !same && input.toAmount === null) throw fieldError('toAmount', 'required');
  if (to && same && input.toAmount !== null && input.toAmount !== input.amount) throw fieldError('toAmount', 'bankSameCurrency');
  const toAmount = to && (same ? input.amount : input.toAmount!);
  if (to && !hasScale(toAmount!, to.currency.decimals)) throw fieldError('toAmount', 'scale');
  const base = company.baseCurrencyCode;
  const rate = account.currencyCode === base ? '1' : (input.rate ?? (await findRate(tx, account.currencyCode, base, input.date)).rate);
  const needed = input.kind === 'IN' || input.kind === 'OUT' || fee !== '0';
  if (needed && rate === null) throw fieldError('rate', 'rateMissing');
  const baseAmount = rate === null ? null : new D(input.amount).times(rate).toDecimalPlaces(company.baseCurrency.decimals);
  if (baseAmount && !fitsAmount(baseAmount.toFixed())) throw new AppError(422, 'salesTooLarge');
  const code = await nextCode(tx, 'BK', input.date);
  const bank = `${account.code} ${account.bankName}`;
  const toBank = to ? `${to.code} ${to.bankName}` : '';
  const type = input.kind === 'IN' || input.kind === 'OUT' ? input.type : '';
  const row = await tx.bankEntry.create({
    data: {
      id, code, kind: input.kind, type, date: toDate(input.date), accountId: account.id, bank, currencyCode: account.currencyCode, amount: input.amount, bankFee: fee,
      toAccountId: to?.id, toBank, toCurrencyCode: to?.currencyCode ?? '', toAmount, baseCurrencyCode: base, rate, baseAmount,
      party: to ? '' : input.party, reference: input.reference, remark: input.remark, createdById: actor.id, createdByName: actor.name,
    },
  });
  await writeAudit(tx, actor, {
    entity: 'bank-entries',
    entityId: id,
    label: `${code} ${bank}`,
    action: 'CREATE',
    changes: {
      bankKind: [null, input.kind],
      ...(type && { bankType: [null, type] }),
      date: [null, input.date],
      amount: [null, `${input.amount} ${account.currencyCode}`],
      ...(to && { toAccount: [null, `${toBank}: ${toAmount} ${to.currencyCode}`] }),
      ...(fee !== '0' && { bankFee: [null, `${fee} ${account.currencyCode}`] }),
      ...(row.party && { party: [null, row.party] }),
      ...(input.reference && { reference: [null, input.reference] }),
      ...(input.remark && { remark: [null, input.remark] }),
    },
  });
  return row;
}

/** 作废一笔银行进出,必须在事务里调用 */
export async function voidEntry(tx: Tx, actor: Actor, before: BankEntry, version: number, reason: string, field = 'reason') {
  if (before.status === 'VOID') throw new AppError(422, 'salesStatus');
  if (before.kind !== 'OPENING') await checkOpenDate(tx, dayOf(before.date)!, field);
  const { count } = await tx.bankEntry.updateMany({
    where: { id: before.id, version, status: 'VALID' },
    data: { status: 'VOID', version: { increment: 1 }, voidReason: reason, voidedByName: actor.name, voidedAt: new Date() },
  });
  if (count === 0) throw conflict();
  await writeAudit(tx, actor, { entity: 'bank-entries', entityId: before.id, label: `${before.code} ${before.bank}`, action: 'VOID', changes: { reason: [null, reason] } });
}
