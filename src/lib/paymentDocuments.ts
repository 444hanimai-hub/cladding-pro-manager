/**
 * paymentDocuments.ts
 *
 * Расчёты по платёжным документам (счетам) проекта — чистые функции без обращений
 * к Firestore, чтобы их можно было проверять отдельно от интерфейса.
 *
 * ИДЕЯ. Счёт хранит ИСХОДНЫЕ суммы по материалам (как выставил поставщик / как выставили
 * заказчику) и список ПЛАТЕЖЕЙ (предоплата, доплаты) — у каждого своя дата и целый %.
 * Финансовые операции (Expense) хранят то, что ФАКТИЧЕСКИ перечислено: по каждому платежу
 * и каждой строке счёта — одна операция на сумму «исходная × % платежа». Итоги, маржа и
 * план-факт считаются по операциям, как и раньше, — поэтому в таблице «по материалам» и
 * в таблице «по документам» цифры всегда сходятся.
 *
 * ОПЕРАЦИИ БЫВАЮТ ДВУХ ВИДОВ (см. Expense.paymentId):
 *  • созданные платежом (paymentId заполнен) — система пересчитывает их при правке счёта;
 *  • ручные (ссылка на счёт есть, paymentId нет) — внесены через форму расхода/поступления,
 *    их сумма не меняется сама.
 *
 * КОПЕЙКИ. Каждая сумма округляется математически до сотых. Платёж, который доводит счёт
 * до 100 %, считается не по проценту, а как ОСТАТОК (исходная сумма минус уже оплаченное
 * по этой строке) — поэтому накопленные округления гасятся и итог сходится со счётом
 * до копейки.
 */

import { Expense, PaymentDocument, PaymentDocumentLine, PaymentDocumentPayment } from '../types';

/** Математическое округление до копеек. */
export function round2(n: number): number {
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** "200 000" или "200 000,50" — копейки показываются, только если они есть. */
export function formatMoney(n: number): string {
    const v = round2(n || 0);
    const hasCents = Math.abs(v - Math.round(v)) > 0.0001;
    return v.toLocaleString('ru-RU', {
        minimumFractionDigits: hasCents ? 2 : 0,
        maximumFractionDigits: 2,
    });
}

/** Название документа для сравнения на уникальность: без регистра и лишних пробелов. */
export function normalizeDocumentName(name: string): string {
    return (name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function isDocumentNameTaken(docs: PaymentDocument[], name: string, exceptId?: string): boolean {
    const n = normalizeDocumentName(name);
    if (!n) return false;
    return docs.some(d => d.id !== exceptId && normalizeDocumentName(d.name) === n);
}

export function getDocumentTotal(doc: PaymentDocument): number {
    return round2((doc.lines || []).reduce((s, l) => s + (l.amount || 0), 0));
}

/** Сумма процентов всех платежей документа. */
export function getPaymentsPercentSum(doc: PaymentDocument, exceptPaymentId?: string): number {
    return (doc.payments || [])
        .filter(p => p.id !== exceptPaymentId)
        .reduce((s, p) => s + (p.percent || 0), 0);
}

/** Допуск при сравнении процентов: проценты бывают дробными и копят ошибку округления. */
const PCT_EPS = 1e-7;

/** Сколько процентов ещё можно внести доплатой (100 − уже внесённые платежи). */
export function getRemainingPercent(doc: PaymentDocument, exceptPaymentId?: string): number {
    const left = 100 - getPaymentsPercentSum(doc, exceptPaymentId);
    return left < PCT_EPS ? 0 : Math.round(left * 1e9) / 1e9;
}

/** Процент для подписей: до двух знаков, без лишних нулей («18», «17,99»). */
export function formatPercentShort(p: number): string {
    const r = Math.round((p || 0) * 100) / 100;
    return r.toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

export function getDocumentOperations(doc: PaymentDocument, expenses: Expense[]): Expense[] {
    return expenses.filter(e => e.paymentDocumentId === doc.id);
}

/** Операции документа, внесённые вручную (без paymentId). */
export function getManualOperations(doc: PaymentDocument, expenses: Expense[]): Expense[] {
    return getDocumentOperations(doc, expenses).filter(e => !e.paymentId);
}

/** Сколько оплачено по документу всего (созданные платежами + ручные операции). */
export function getPaidTotal(doc: PaymentDocument, expenses: Expense[]): number {
    return round2(getDocumentOperations(doc, expenses).reduce((s, e) => s + (e.amount || 0), 0));
}

/** Оплачено по каждому материалу документа. */
export function getPaidByMaterial(doc: PaymentDocument, expenses: Expense[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const e of getDocumentOperations(doc, expenses)) {
        if (!e.materialId) continue;
        out[e.materialId] = round2((out[e.materialId] || 0) + (e.amount || 0));
    }
    return out;
}

/** Процент оплаты: оплачено ÷ исходная сумма (по документу целиком или по одной строке). */
export function getPaidPercent(paid: number, total: number): number {
    if (!total) return 0;
    return (paid / total) * 100;
}

/** "70 %" / "33,3 %" — целые без десятичных, остальные с одним знаком. */
export function formatPercent(p: number): string {
    const r = Math.round(p * 10) / 10;
    return `${Number.isInteger(r) ? r : r.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
}

/** Подпись платежа: «Предоплата 70 %», «Доплата 30 %», «Оплата 100 %». */
export function getPaymentLabel(doc: PaymentDocument, payment: PaymentDocumentPayment): string {
    const idx = (doc.payments || []).findIndex(p => p.id === payment.id);
    if (idx <= 0) return payment.percent >= 100 - PCT_EPS ? 'Оплата 100 %' : `Предоплата ${formatPercentShort(payment.percent)} %`;
    return `Доплата ${formatPercentShort(payment.percent)} %`;
}

/** Подсказка для нового материала в счёте, где уже были платежи. */
export function describePaymentsForNewLine(doc: PaymentDocument): string {
    const n = (doc.payments || []).length;
    if (n === 0) return '';
    if (n === 1) {
        const p = doc.payments[0];
        return p.percent >= 100 - PCT_EPS ? 'По новому материалу будет зафиксирована оплата 100 %' : `По новому материалу будет зафиксирована предоплата ${formatPercentShort(p.percent)} %`;
    }
    const rest = doc.payments.slice(1).map(p => `${formatPercentShort(p.percent)} %`).join(', ');
    return `По новому материалу будут зафиксированы предоплата ${formatPercentShort(doc.payments[0].percent)} % и доплата ${rest}`;
}

/**
 * Находит плановый расход по материалу и виду расхода — чтобы факт по счёту
 * сразу попал под нужный план в план-факте. Если подходящих несколько или нет
 * ни одного — привязки нет (как у расхода, внесённого без ссылки на план).
 */
function findPlannedLink(expenses: Expense[], materialId: string, category?: string): string | undefined {
    if (!category) return undefined;
    const candidates = expenses.filter(e =>
        (e.type || 'actual') === 'planned' && e.materialId === materialId && e.category === category
    );
    return candidates.length === 1 ? candidates[0].id : undefined;
}

/** Исходный ключ операции платежа: платёж + материал. */
const opKey = (paymentId: string, materialId: string) => `${paymentId}::${materialId}`;

/**
 * Суммы операций по платежам для одной строки счёта.
 * Возвращает сумму для каждого платежа (по порядку), с учётом ручных операций
 * по этому материалу (они уже оплатили часть строки) и правилом «закрывающий
 * платёж = остаток».
 */
export function computeLineAmounts(
    line: PaymentDocumentLine,
    payments: PaymentDocumentPayment[],
    manualPaid: number
): number[] {
    const remaining = round2(Math.max(0, line.amount - manualPaid));
    const result: number[] = [];
    let prev = 0;
    let cumPercent = 0;
    for (const p of payments) {
        cumPercent += p.percent || 0;
        const room = round2(Math.max(0, remaining - prev));
        const closing = cumPercent >= 100 - PCT_EPS;
        const byPercent = round2((line.amount * (p.percent || 0)) / 100);
        const amt = closing ? room : Math.min(byPercent, room);
        result.push(round2(Math.max(0, amt)));
        prev = round2(prev + amt);
    }
    return result;
}

function describeOperation(doc: PaymentDocument, payment: PaymentDocumentPayment): string {
    return `${doc.name} · ${getPaymentLabel(doc, payment)}`;
}

/**
 * Собирает операции, которые должен иметь документ по своим платежам.
 * Уже существующие операции того же платежа/материала сохраняют свой id
 * (чтобы ссылки и порядок не прыгали), остальные получают новый.
 */
export function buildPaymentOperations(doc: PaymentDocument, expenses: Expense[]): Expense[] {
    const existing = getDocumentOperations(doc, expenses);
    const existingByKey = new Map<string, Expense>();
    for (const e of existing) {
        if (e.paymentId && e.materialId) existingByKey.set(opKey(e.paymentId, e.materialId), e);
    }
    const manual = existing.filter(e => !e.paymentId);
    const out: Expense[] = [];

    const lines = doc.lines || [];
    const payments = doc.payments || [];
    const amountsByLine: number[][] = lines.map(line => {
        const manualPaid = round2(manual.filter(e => e.materialId === line.materialId).reduce((s, e) => s + (e.amount || 0), 0));
        return computeLineAmounts(line, payments, manualPaid);
    });

    // Если сумму платежа вводили вручную, процент — дробный, и построчные округления могут
    // разойтись с введённым числом на копейки. Разницу (если она именно такая мелкая)
    // относим на самую крупную строку — тогда итог платежа равен введённой сумме до копейки.
    // Закрывающий платёж (доводит счёт до 100 %) считается как остаток и не правится.
    let cum = 0;
    payments.forEach((payment, pi) => {
        cum += payment.percent || 0;
        if (cum >= 100 - PCT_EPS || !(payment.amount && payment.amount > 0)) return;
        const sum = round2(amountsByLine.reduce((s, a) => s + (a[pi] || 0), 0));
        const diff = round2(payment.amount - sum);
        if (diff === 0 || Math.abs(diff) > 0.01 * lines.length + 0.005) return;
        let best = -1;
        lines.forEach((l, li) => { if ((amountsByLine[li][pi] || 0) > 0 && (best === -1 || l.amount > lines[best].amount)) best = li; });
        if (best !== -1) amountsByLine[best][pi] = round2(Math.max(0, amountsByLine[best][pi] + diff));
    });

    lines.forEach((line, li) => {
        const amounts = amountsByLine[li];
        payments.forEach((payment, i) => {
            const amount = amounts[i];
            if (!(amount > 0)) return;
            const prev = existingByKey.get(opKey(payment.id, line.materialId));
            const op: Expense = {
                id: prev?.id || crypto.randomUUID(),
                date: payment.date,
                category: doc.type === 'expense' ? (doc.category || '') : '',
                categoryId: doc.type === 'expense' ? doc.categoryId : undefined,
                type: 'actual',
                operationType: doc.type,
                materialId: line.materialId,
                plannedExpenseId: doc.type === 'expense' ? findPlannedLink(expenses, line.materialId, doc.category) : undefined,
                amount,
                description: describeOperation(doc, payment),
                paymentDocumentId: doc.id,
                paymentId: payment.id,
            };
            out.push(op);
        });
    });
    return out;
}

export interface ReconcileChange {
    kind: 'create' | 'update' | 'remove';
    materialId?: string;
    date: string;
    /** Что это за операция — для показа пользователю. */
    label: string;
    oldAmount?: number;
    newAmount?: number;
    /** true — ручная операция (удаляется вместе со строкой счёта). */
    manual?: boolean;
}

export interface ReconcileResult {
    /** Полный новый список операций проекта. */
    expenses: Expense[];
    /** Что изменилось в операциях именно этого документа (для подтверждения пользователем). */
    changes: ReconcileChange[];
}

/**
 * Приводит операции проекта в соответствие с документом:
 *  • операции платежей пересчитываются/создаются/удаляются по строкам и платежам;
 *  • операции (и созданные платежами, и ручные) по материалам, которых в документе
 *    больше нет, удаляются;
 *  • ручные операции по материалам документа остаются как есть.
 * Операции других документов и без документа не затрагиваются.
 */
export function reconcileDocumentOperations(
    doc: PaymentDocument,
    expenses: Expense[],
    labelOf: (materialId?: string) => string
): ReconcileResult {
    const materialIds = new Set((doc.lines || []).map(l => l.materialId));
    const existing = getDocumentOperations(doc, expenses);
    const manualAll = existing.filter(e => !e.paymentId);
    const manualKept = manualAll.filter(e => e.materialId && materialIds.has(e.materialId));
    const manualRemoved = manualAll.filter(e => !(e.materialId && materialIds.has(e.materialId)));

    // Для сборки используем документ с ручными операциями, которые остаются.
    const base = expenses.filter(e => e.paymentDocumentId !== doc.id);
    const built = buildPaymentOperations(doc, [...base, ...manualKept, ...existing.filter(e => !!e.paymentId)]);

    const changes: ReconcileChange[] = [];
    const prevGenerated = existing.filter(e => !!e.paymentId);
    const prevById = new Map(prevGenerated.map(e => [e.id, e]));
    const builtIds = new Set(built.map(e => e.id));

    for (const op of built) {
        const prev = prevById.get(op.id);
        if (!prev) {
            changes.push({ kind: 'create', materialId: op.materialId, date: op.date, label: `${labelOf(op.materialId)} — ${op.description}`, newAmount: op.amount });
        } else if (
            round2(prev.amount) !== round2(op.amount) || prev.date !== op.date ||
            (prev.category || '') !== (op.category || '') || prev.description !== op.description
        ) {
            if (round2(prev.amount) !== round2(op.amount) || prev.date !== op.date) {
                changes.push({ kind: 'update', materialId: op.materialId, date: op.date, label: `${labelOf(op.materialId)} — ${op.description}`, oldAmount: prev.amount, newAmount: op.amount });
            }
        }
    }
    for (const prev of prevGenerated) {
        if (!builtIds.has(prev.id)) {
            changes.push({ kind: 'remove', materialId: prev.materialId, date: prev.date, label: `${labelOf(prev.materialId)} — ${prev.description || ''}`.trim(), oldAmount: prev.amount });
        }
    }
    for (const m of manualRemoved) {
        changes.push({ kind: 'remove', materialId: m.materialId, date: m.date, label: `${labelOf(m.materialId)} — ${m.description || (m.operationType === 'income' ? 'Поступление' : m.category || 'Расход')} (внесено вручную)`, oldAmount: m.amount, manual: true });
    }

    return { expenses: [...base, ...manualKept, ...built], changes };
}

/** Удаляет документ вместе с его созданными платежами операциями — только если ручных нет. */
export function canDeleteDocument(doc: PaymentDocument, expenses: Expense[]): { ok: boolean; reason?: string } {
    const ops = getDocumentOperations(doc, expenses);
    if (ops.length > 0) {
        return { ok: false, reason: `По счёту «${doc.name}» есть финансовые операции (${ops.length}). Сначала удалите платежи по счёту, а затем сам документ.` };
    }
    return { ok: true };
}