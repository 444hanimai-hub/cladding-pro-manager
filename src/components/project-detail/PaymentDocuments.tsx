/**
 * PaymentDocuments.tsx
 *
 * Платёжные документы (счета, накладные) на вкладке «Финансы»: окно создания/правки
 * документа, окно платежа («Доплата по счету»), и сам вид «по документам».
 * Вся арифметика — в lib/paymentDocuments.ts; здесь только интерфейс. Сохранение в
 * Firestore делает FinanceTab (одной записью finance: документы + операции).
 */
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { collection, onSnapshot, doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { motion } from 'motion/react';
import { X, Trash2, Paperclip, ExternalLink, Loader2, FileText, Plus, Pencil } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
    round2,
    formatMoney,
    formatPercent,
    formatPercentShort,
    isDocumentNameTaken,
    getDocumentTotal,
    getDocumentOperations,
    getManualOperations,
    getPaidTotal,
    getPaidByMaterial,
    getPaidPercent,
    getRemainingPercent,
    getPaymentLabel,
    describePaymentsForNewLine,
    reconcileDocumentOperations,
    ReconcileChange,
} from '../../lib/paymentDocuments';
import { Project, Expense, ExpenseReceiptFile, PaymentDocument, PaymentDocumentLine, PaymentDocumentPayment } from '../../types';
import { DatePicker } from '../ui/DatePicker';
import { ensureGoogleToken, getStoredGoogleToken } from '../../services/googleCalendarAuth';
import { ensureProjectDocsFolder, findOrCreateSubfolder, formatDateYMD } from '../../lib/googleDriveFolders';
import { uploadFileToDrive, deleteDriveFile, buildReceiptFileName } from '../../lib/googleDriveFiles';

const EXPENSES_SUBFOLDER_NAME = 'Документы по финансовым операциям';

export interface MaterialOption {
    id: string;
    /** Полная склейка «Наименование, Характеристики, Поставщик» — как в таблице финансов. */
    label: string;
}

const inputClass = "w-full bg-surface border border-line rounded-md px-3 h-9 text-[13px] text-ink focus:border-ochre focus:outline-none transition-colors placeholder:text-ink-4 disabled:opacity-60 disabled:cursor-not-allowed";
const selectClass = cn(inputClass, "appearance-none cursor-pointer");
const labelClass = "block text-[8.5px] font-semibold uppercase tracking-[0.16em] text-[#8A8574] mb-1.5";
const todayYMD = () => new Date().toISOString().split('T')[0];

function formatDateRu(dateStr: string): string {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

// ───────────────────────── ввод суммы с копейками ─────────────────────────

/** Разбирает вводимый текст суммы: пробелы разрядов расставляются сами, после запятой — не больше 2 знаков. */
function parseMoneyText(raw: string): { text: string; value: number } {
    const cleaned = raw.replace(/[^\d.,]/g, '').replace(/\./g, ',');
    const commaIdx = cleaned.indexOf(',');
    const intDigits = (commaIdx === -1 ? cleaned : cleaned.slice(0, commaIdx)).replace(/,/g, '');
    const fracDigits = commaIdx === -1 ? '' : cleaned.slice(commaIdx + 1).replace(/,/g, '').slice(0, 2);
    const intGrouped = intDigits ? Number(intDigits).toLocaleString('ru-RU') : (commaIdx !== -1 ? '0' : '');
    return {
        text: intGrouped + (commaIdx !== -1 ? ',' + fracDigits : ''),
        value: round2(Number(`${intDigits || '0'}.${fracDigits || '0'}`) || 0),
    };
}

function MoneyInput({ value, onChange, placeholder, className }: {
    value: number;
    onChange: (v: number) => void;
    placeholder?: string;
    className?: string;
}) {
    const [text, setText] = useState(value ? value.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) : '');
    return (
        <input
            type="text"
            inputMode="decimal"
            value={text}
            onChange={(e) => {
                const parsed = parseMoneyText(e.target.value);
                setText(parsed.text);
                onChange(parsed.value);
            }}
            placeholder={placeholder || '0,00'}
            className={cn(inputClass, className)}
        />
    );
}

// ───────────────────────── выбор материала с полным названием ─────────────────────────

/** Выпадающий список, где название материала показывается целиком (с переносом строк),
 * чтобы различать материалы, у которых совпадает начало названия. */
function MaterialPicker({ value, options, takenIds, missingLabel, onChange }: {
    value: string;
    options: MaterialOption[];
    takenIds: string[];
    missingLabel: string;
    onChange: (id: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const handler = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);
    const current = options.find(o => o.id === value);
    const text = current?.label || missingLabel || '';
    return (
        <div ref={rootRef} className="relative">
            <button
                type="button"
                onClick={() => setOpen(o => !o)}
                className="w-full min-h-9 bg-surface border border-line rounded-md px-3 py-2 text-left text-[12.5px] leading-snug text-ink focus:border-ochre focus:outline-none transition-colors whitespace-normal break-words"
            >
                {text || <span className="text-ink-4">Выберите материал…</span>}
            </button>
            {open && (
                <ul className="absolute left-0 right-0 top-full mt-1 z-30 max-h-64 overflow-y-auto rounded-md border border-line bg-surface shadow-lg">
                    {options.map(o => {
                        const taken = o.id !== value && takenIds.includes(o.id);
                        return (
                            <li key={o.id}>
                                <button
                                    type="button"
                                    disabled={taken}
                                    onClick={() => { onChange(o.id); setOpen(false); }}
                                    className={cn(
                                        'w-full px-3 py-2 text-left text-[12.5px] leading-snug whitespace-normal break-words border-b border-line last:border-b-0 transition-colors',
                                        o.id === value ? 'bg-surface-2 font-semibold' : 'hover:bg-surface-2',
                                        taken && 'opacity-40 cursor-not-allowed hover:bg-transparent'
                                    )}
                                >
                                    {o.label}{taken ? ' (уже в счёте)' : ''}
                                </button>
                            </li>
                        );
                    })}
                    {options.length === 0 && <li className="px-3 py-2 text-[12px] text-ink-4">Нет материалов</li>}
                </ul>
            )}
        </div>
    );
}

// ───────────────────────── связка «% ↔ фактическая сумма» ─────────────────────────

export interface PercentAmountValue {
    /** Процент (может быть дробным), в точности как он пойдёт в платёж. */
    percent: number;
    /** Заполнено, только если сумму ввели вручную (процент тогда вычислен из неё). */
    amount?: number;
    valid: boolean;
}

/** Текст процента: цифры и одна запятая, до 6 знаков после неё. */
function sanitizePercentText(raw: string): string {
    const cleaned = raw.replace(/[^\d.,]/g, '').replace(/\./g, ',');
    const idx = cleaned.indexOf(',');
    if (idx === -1) return cleaned.slice(0, 3);
    return cleaned.slice(0, idx).slice(0, 3) + ',' + cleaned.slice(idx + 1).replace(/,/g, '').slice(0, 6);
}

function percentTextToNumber(text: string): number {
    const n = Number(text.replace(',', '.'));
    return isFinite(n) ? n : 0;
}

/** Процент для показа в поле: до 4 знаков после запятой, без лишних нулей. */
function percentToText(p: number): string {
    if (!p) return '';
    return (Math.round(p * 1e4) / 1e4).toLocaleString('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
}

/**
 * Два связанных поля: «% перечисления» и «Фактическая сумма». Что ввели последним —
 * то и считается исходным, второе пересчитывается из него (как «% накрутки ↔ цена»):
 * ввели процент — получилась сумма; ввели сумму — получился (возможно дробный) процент.
 */
function PercentAmountFields({ total, maxPercent, initialPercent, initialAmount, disabled, onChange }: {
    total: number;
    maxPercent: number;
    initialPercent: number;
    initialAmount?: number;
    disabled?: boolean;
    onChange: (v: PercentAmountValue) => void;
}) {
    const [source, setSource] = useState<'percent' | 'amount'>(initialAmount ? 'amount' : 'percent');
    const [percentText, setPercentText] = useState(initialAmount ? '' : percentToText(initialPercent));
    const [amountText, setAmountText] = useState(initialAmount ? initialAmount.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) : '');

    const typedPercent = percentTextToNumber(percentText);
    const typedAmount = parseMoneyText(amountText).value;

    const percent = source === 'percent'
        ? typedPercent
        : (total > 0 ? Math.round((typedAmount / total) * 100 * 1e10) / 1e10 : 0);
    const amount = source === 'amount' ? typedAmount : round2((total * typedPercent) / 100);

    const maxAmount = round2((total * maxPercent) / 100);
    const valid = percent > 0 && percent <= maxPercent + 1e-9 && amount > 0 && amount <= maxAmount + 0.011;

    useEffect(() => {
        onChange({
            percent: percent >= 100 - 1e-9 ? 100 : percent,
            amount: source === 'amount' ? typedAmount : undefined,
            valid,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [percent, amount, source, valid]);

    const shownPercent = source === 'percent' ? percentText : percentToText(percent);
    const shownAmount = source === 'amount' ? amountText : (amount ? amount.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) : '');
    const touched = source === 'percent' ? percentText !== '' : amountText !== '';

    return (
        <div>
            <div className="grid grid-cols-[130px_1fr] gap-3">
                <div>
                    <label className={labelClass} title="Процент от суммы, который фактически перечислен">% перечисления</label>
                    <input
                        type="text"
                        inputMode="decimal"
                        value={shownPercent}
                        disabled={disabled}
                        onChange={e => { setSource('percent'); setPercentText(sanitizePercentText(e.target.value)); }}
                        className={inputClass}
                        placeholder="100"
                    />
                </div>
                <div>
                    <label className={labelClass} title="Сумма, которая фактически перечислена">Фактическая сумма, ₽</label>
                    <input
                        type="text"
                        inputMode="decimal"
                        value={shownAmount}
                        disabled={disabled}
                        onChange={e => { setSource('amount'); setAmountText(parseMoneyText(e.target.value).text); }}
                        className={inputClass}
                        placeholder="0,00"
                    />
                </div>
            </div>
            {disabled ? null : total <= 0 ? (
                <p className="text-[10.5px] text-ink-4">Сначала укажите материалы и суммы по счёту — затем можно ввести процент или сумму.</p>
            ) : touched && !valid ? (
                <p className="text-[10.5px] text-[#9B3F54] mt-1">
                    Процент должен быть больше 0 и не больше {formatPercentShort(maxPercent)} %, сумма — не больше {formatMoney(maxAmount)} ₽
                </p>
            ) : (
                <p className="text-[10.5px] text-ink-4 mt-1">Введите процент — сумма посчитается сама, или введите сумму — посчитается процент (он может быть дробным).</p>
            )}
        </div>
    );
}

// ───────────────────────── модалка документа (создание / правка) ─────────────────────────

interface DraftLine { id: string; materialId: string; amount: number }

export function PaymentDocumentModal({
                                         project, documents, expenses, materialOptions, editingDoc, defaultType, accessToken, onConnectCalendar, onPreview, onClose, onSave,
                                     }: {
    project: Project;
    documents: PaymentDocument[];
    expenses: Expense[];
    materialOptions: MaterialOption[];
    editingDoc: PaymentDocument | null;
    defaultType?: 'income' | 'expense';
    accessToken?: string | null;
    onConnectCalendar?: () => Promise<boolean>;
    /** Что изменится в операциях при сохранении этого документа (для подтверждения при правке). */
    onPreview: (doc: PaymentDocument) => ReconcileChange[];
    onClose: () => void;
    onSave: (doc: PaymentDocument) => void | Promise<void>;
}) {
    const isEditing = !!editingDoc;
    const labelOf = (id?: string) => materialOptions.find(m => m.id === id)?.label || 'Материал удалён из проекта';

    const [name, setName] = useState(editingDoc?.name || '');
    const [type, setType] = useState<'income' | 'expense'>(editingDoc?.type || defaultType || 'income');
    const [date, setDate] = useState(editingDoc?.date || todayYMD());
    const [category, setCategory] = useState(editingDoc?.category || '');
    const [pa, setPa] = useState<PercentAmountValue>({ percent: 100, valid: true });
    const [lines, setLines] = useState<DraftLine[]>(
        editingDoc && editingDoc.lines.length > 0
            ? editingDoc.lines.map(l => ({ id: l.id, materialId: l.materialId, amount: l.amount }))
            : [{ id: crypto.randomUUID(), materialId: '', amount: 0 }]
    );
    const [receipts, setReceipts] = useState<ExpenseReceiptFile[]>(editingDoc?.receipts || []);
    const [isUploading, setIsUploading] = useState(false);
    const [isConnecting, setIsConnecting] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [pending, setPending] = useState<ReconcileChange[] | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const [expenseCategories, setExpenseCategories] = useState<string[]>([]);
    useEffect(() => {
        const unsub = onSnapshot(collection(db, 'expense_categories'), (snap) => {
            setExpenseCategories(snap.docs.map(d => d.data().name as string).filter(Boolean));
        });
        return () => unsub();
    }, []);

    const nameTaken = isDocumentNameTaken(documents, name, editingDoc?.id);
    const usedMaterialIds = lines.map(l => l.materialId).filter(Boolean);
    const hasDuplicateMaterial = new Set(usedMaterialIds).size !== usedMaterialIds.length;
    const linesValid = lines.length > 0 && lines.every(l => l.materialId && l.amount > 0) && !hasDuplicateMaterial;
    const percentValid = isEditing || pa.valid;
    const categoryValid = type === 'income' || !!category;
    const canSubmit = !!name.trim() && !nameTaken && !!date && linesValid && percentValid && categoryValid && !isSaving;
    const total = round2(lines.reduce((s, l) => s + (l.amount || 0), 0));

    const buildDoc = (): PaymentDocument => {
        const cleanLines: PaymentDocumentLine[] = lines.map(l => ({ id: l.id, materialId: l.materialId, amount: round2(l.amount) }));
        if (editingDoc) {
            return {
                ...editingDoc,
                name: name.trim(),
                date,
                category: editingDoc.type === 'expense' ? category : undefined,
                lines: cleanLines,
                // Дата документа = дата первого платежа.
                payments: editingDoc.payments.map((p, i) => (i === 0 ? { ...p, date } : p)),
                receipts: receipts.length > 0 ? receipts : undefined,
            };
        }
        return {
            id: crypto.randomUUID(),
            name: name.trim(),
            type,
            date,
            category: type === 'expense' ? category : undefined,
            lines: cleanLines,
            payments: [{ id: crypto.randomUUID(), date, percent: pa.percent, amount: pa.amount }],
            receipts: receipts.length > 0 ? receipts : undefined,
        };
    };

    // Сколько будет фактически зафиксировано первым платежом — показываем при создании.
    const createPreview = useMemo(() => {
        if (isEditing || !linesValid || !percentValid) return null;
        const tmp: PaymentDocument = {
            id: 'tmp', name: name || 'Документ', type, date, category, lines: lines.map(l => ({ id: l.id, materialId: l.materialId, amount: round2(l.amount) })),
            payments: [{ id: 'tmp-p', date, percent: pa.percent, amount: pa.amount }],
        };
        const r = reconcileDocumentOperations(tmp, [], labelOf);
        return round2(r.expenses.reduce((s, e) => s + e.amount, 0));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isEditing, linesValid, percentValid, lines, pa, type, category, date, name]);

    // Новые материалы в счёте, где уже были платежи — предупреждаем, что по ним тоже зафиксируются платежи.
    const newLineNotice = useMemo(() => {
        if (!editingDoc || editingDoc.payments.length === 0) return '';
        const hasNew = lines.some(l => l.materialId && !editingDoc.lines.some(el => el.materialId === l.materialId));
        return hasNew ? describePaymentsForNewLine(editingDoc) : '';
    }, [editingDoc, lines]);

    const handleSubmit = async () => {
        if (!canSubmit) return;
        const newDoc = buildDoc();
        if (isEditing) {
            const changes = onPreview(newDoc);
            if (changes.length > 0) {
                setPending(changes);
                return;
            }
        }
        setIsSaving(true);
        try { await onSave(newDoc); } finally { setIsSaving(false); }
    };

    const handleConfirmPending = async () => {
        setIsSaving(true);
        try { await onSave(buildDoc()); } finally { setIsSaving(false); }
    };

    const handleAttachFiles = async (fileList: FileList | null) => {
        if (!fileList || fileList.length === 0) return;
        const token = await ensureGoogleToken();
        if (!token) {
            alert('Нет доступа к Google Диску. Нажмите «Добавить документ» ещё раз и подтвердите вход в окне Google.');
            return;
        }
        setIsUploading(true);
        try {
            const docsFolder = await ensureProjectDocsFolder(project, token);
            if (docsFolder.id !== project.driveDocsFolderId) {
                await updateDoc(doc(db, 'projects', project.id), {
                    driveDocsFolderId: docsFolder.id,
                    driveDocsFolderLink: docsFolder.link,
                    updatedAt: serverTimestamp(),
                }).catch(console.error);
            }
            const folder = await findOrCreateSubfolder(docsFolder.id, EXPENSES_SUBFOLDER_NAME, token);
            const dateYMD = formatDateYMD(date);
            const files = Array.from(fileList);
            const added: ExpenseReceiptFile[] = [];
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                const filename = buildReceiptFileName(dateYMD, name.trim() || 'Документ', total, file.name, receipts.length + i + 1);
                const uploaded = await uploadFileToDrive(file, filename, folder.id, token);
                added.push({ id: crypto.randomUUID(), driveFileId: uploaded.id, driveFileLink: uploaded.link, fileName: filename });
            }
            setReceipts(prev => [...prev, ...added]);
        } catch (error) {
            console.error('Не удалось прикрепить документ:', error);
            alert('Не удалось загрузить документ на Google Drive. Попробуйте ещё раз.');
        } finally {
            setIsUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    const handleRemoveReceipt = async (receipt: ExpenseReceiptFile) => {
        if (!window.confirm(`Удалить документ «${receipt.fileName}»? Файл будет удалён и с Google Диска — это действие нельзя отменить.`)) return;
        const token = await ensureGoogleToken();
        if (token) {
            try {
                await deleteDriveFile(receipt.driveFileId, token);
            } catch (error) {
                console.error('Не удалось удалить файл на Google Drive:', error);
                alert('Не удалось удалить файл на Google Диске. Попробуйте ещё раз.');
                return;
            }
        }
        setReceipts(prev => prev.filter(r => r.id !== receipt.id));
    };

    const handleConnectGoogle = async () => {
        if (!onConnectCalendar || isConnecting) return;
        setIsConnecting(true);
        try { await onConnectCalendar(); } finally { setIsConnecting(false); }
    };

    const updateLine = (id: string, patch: Partial<DraftLine>) => setLines(prev => prev.map(l => (l.id === id ? { ...l, ...patch } : l)));

    return (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 overflow-y-auto">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 bg-ink/40 backdrop-blur-sm" />
            <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 12 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 12 }}
                className="relative w-full max-w-2xl bg-surface border border-line rounded-2xl shadow-[0_24px_48px_-12px_rgba(48,42,28,0.28)] flex flex-col my-auto max-h-[90vh] overflow-hidden"
            >
                <div className="px-6 py-4 border-b border-line flex items-center justify-between shrink-0">
                    <h2 className="font-serif text-[20px] font-medium text-ink leading-tight">
                        {isEditing ? 'Редактировать платёжный документ' : 'Добавить платёжный документ'}
                    </h2>
                    <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-full text-ink-3 hover:bg-surface-2 hover:text-ink transition-colors">
                        <X size={16} />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-6 space-y-5 custom-scrollbar">
                    {pending ? (
                        <div className="rounded-xl border border-ochre/35 bg-[#FBF5E8] p-4 space-y-3">
                            <p className="text-[13px] font-semibold text-ink">Проверьте, что изменится в финансовых операциях</p>
                            <ul className="space-y-2 max-h-[300px] overflow-y-auto">
                                {pending.map((c, i) => (
                                    <li key={i} className="text-[12.5px] text-ink leading-snug">
                                        <span className={cn(
                                            'font-semibold',
                                            c.kind === 'create' && 'text-[#2f5e3f]',
                                            c.kind === 'update' && 'text-[#B48444]',
                                            c.kind === 'remove' && 'text-[#9B3F54]'
                                        )}>
                                            {c.kind === 'create' ? 'Будет добавлено' : c.kind === 'update' ? 'Будет изменено' : 'Будет удалено'}:
                                        </span>{' '}
                                        {c.label}
                                        {c.kind === 'create' && ` — ${formatMoney(c.newAmount || 0)} ₽`}
                                        {c.kind === 'update' && ` — было ${formatMoney(c.oldAmount || 0)} ₽, станет ${formatMoney(c.newAmount || 0)} ₽`}
                                        {c.kind === 'remove' && ` — ${formatMoney(c.oldAmount || 0)} ₽`}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ) : (
                        <>
                            <div>
                                <label className={labelClass}>Наименование документа</label>
                                <input
                                    value={name}
                                    onChange={e => setName(e.target.value)}
                                    placeholder="Например: Счёт 12345 или Накладная 345"
                                    className={inputClass}
                                    autoFocus
                                />
                                {nameTaken && <p className="text-[10.5px] text-[#9B3F54] mt-1">Документ с таким названием в этом проекте уже есть</p>}
                            </div>

                            <div className={cn('grid gap-3', type === 'expense' ? 'grid-cols-[1fr_130px_1fr]' : 'grid-cols-[1fr_130px]')}>
                                <div>
                                    <label className={labelClass}>Тип</label>
                                    <select value={type} onChange={e => setType(e.target.value as 'income' | 'expense')} disabled={isEditing} className={selectClass}>
                                        <option value="income">Поступление</option>
                                        <option value="expense">Расход</option>
                                    </select>
                                </div>
                                <div>
                                    <label className={labelClass}>Дата</label>
                                    <DatePicker value={date} onChange={setDate} variant="compact" className="[&_input]:h-9" />
                                </div>
                                {type === 'expense' && (
                                    <div>
                                        <label className={labelClass}>Вид расхода</label>
                                        <select value={category} onChange={e => setCategory(e.target.value)} className={selectClass}>
                                            <option value="">Выберите вид расхода...</option>
                                            {(category && !expenseCategories.includes(category) ? [category, ...expenseCategories] : expenseCategories).map(cat => (
                                                <option key={cat} value={cat}>{cat}</option>
                                            ))}
                                        </select>
                                    </div>
                                )}
                            </div>

                            <div>
                                <label className={labelClass}>Материалы счёта и суммы по ним</label>
                                <div className="space-y-2">
                                    {lines.map(line => (
                                        <div key={line.id} className="space-y-2 rounded-lg border border-line bg-surface-2/40 p-2.5">
                                            <MaterialPicker
                                                value={line.materialId}
                                                options={materialOptions}
                                                takenIds={usedMaterialIds}
                                                missingLabel={line.materialId && !materialOptions.some(m => m.id === line.materialId) ? 'Материал удалён из проекта' : ''}
                                                onChange={id => updateLine(line.id, { materialId: id })}
                                            />
                                            <div className="grid grid-cols-[1fr_32px] gap-2 items-center">
                                                <MoneyInput value={line.amount} onChange={v => updateLine(line.id, { amount: v })} placeholder="Сумма по счёту, ₽" />
                                                <button
                                                    type="button"
                                                    onClick={() => setLines(prev => prev.filter(l => l.id !== line.id))}
                                                    disabled={lines.length <= 1}
                                                    className="h-9 w-8 flex items-center justify-center rounded-md text-ink-3 hover:text-[#9B3F54] hover:bg-[#9B3F54]/5 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
                                                    title="Убрать материал из счёта"
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setLines(prev => [...prev, { id: crypto.randomUUID(), materialId: '', amount: 0 }])}
                                    disabled={lines.length >= materialOptions.length}
                                    className="mt-2 inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-[12px] font-semibold border border-line bg-surface hover:bg-surface-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    <Plus size={13} /> Добавить материал
                                </button>
                                {materialOptions.length === 0 && (
                                    <p className="text-[11px] text-[#9B3F54] mt-2">В проекте пока нет материалов — сначала добавьте их на вкладке «Материалы».</p>
                                )}
                                {hasDuplicateMaterial && <p className="text-[10.5px] text-[#9B3F54] mt-1">Один материал можно указать в счёте только один раз</p>}

                                <div className="mt-3 flex items-center justify-between rounded-md bg-surface-2 border border-line px-3 py-2">
                                    <span className="text-[11.5px] text-ink-3">Итого по счёту</span>
                                    <span className="font-mono text-[13px] font-bold text-ink tabular-nums">{formatMoney(total)} ₽</span>
                                </div>
                                {!isEditing && (
                                    <div className="mt-4">
                                        <p className={labelClass}>Фактически перечислено</p>
                                        <PercentAmountFields
                                            total={total}
                                            maxPercent={100}
                                            initialPercent={100}
                                            onChange={setPa}
                                        />
                                    </div>
                                )}
                                {createPreview !== null && (
                                    <p className="text-[11.5px] text-ink-3 mt-2">
                                        В финансовых операциях будет зафиксировано сейчас ({formatPercentShort(pa.percent)} %): <span className="font-semibold text-ink">{formatMoney(createPreview)} ₽</span>
                                    </p>
                                )}
                                {newLineNotice && (
                                    <p className="text-[11.5px] text-[#B48444] font-medium mt-2">{newLineNotice}</p>
                                )}
                            </div>

                            <div>
                                <label className={labelClass}>Документы (сканы счёта, накладной)</label>

                                {!accessToken && onConnectCalendar && (
                                    <div className="rounded-xl border border-ochre/35 bg-[#FBF5E8] px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
                                        <p className="text-[12px] text-ink-3 leading-snug">Чтобы прикреплять документы, подключите Google.</p>
                                        <button
                                            type="button"
                                            onClick={handleConnectGoogle}
                                            disabled={isConnecting}
                                            className="shrink-0 h-8 px-3 rounded-lg text-[12px] font-semibold bg-[#A67C3C] text-white hover:bg-[#956f35] disabled:opacity-50 transition-colors whitespace-nowrap"
                                        >
                                            {isConnecting ? 'Подключение…' : 'Подключить Google'}
                                        </button>
                                    </div>
                                )}

                                {receipts.length > 0 && (
                                    <div className="flex flex-col gap-1.5 mb-3">
                                        {receipts.map(receipt => (
                                            <div key={receipt.id} className="flex items-center gap-2.5 px-3 py-2 rounded-md bg-surface-2 border border-line">
                                                <FileText size={14} className="text-ink-3 shrink-0" />
                                                <span className="flex-1 min-w-0 text-[12.5px] text-ink truncate">{receipt.fileName}</span>
                                                <a href={receipt.driveFileLink} target="_blank" rel="noopener noreferrer" className="shrink-0 inline-flex items-center gap-1 text-[11.5px] font-medium text-ochre hover:underline">
                                                    <ExternalLink size={11} /> Открыть
                                                </a>
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveReceipt(receipt)}
                                                    className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-ink-3 hover:text-terracotta hover:bg-terracotta/5 transition-colors"
                                                    title="Удалить документ"
                                                >
                                                    <Trash2 size={12} />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                <input ref={fileInputRef} type="file" multiple className="hidden" onChange={e => handleAttachFiles(e.target.files)} />
                                <button
                                    type="button"
                                    onClick={async () => {
                                        if (!getStoredGoogleToken()) {
                                            const t = await ensureGoogleToken();
                                            if (!t) return;
                                        }
                                        fileInputRef.current?.click();
                                    }}
                                    disabled={isUploading}
                                    className="w-full inline-flex items-center justify-center gap-2 h-9 rounded-md text-[12.5px] font-semibold border border-line bg-surface hover:bg-surface-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                >
                                    {isUploading ? <Loader2 size={14} className="animate-spin" /> : <Paperclip size={14} />}
                                    {isUploading ? 'Загружаем…' : 'Добавить документ'}
                                </button>
                            </div>
                        </>
                    )}
                </div>

                <div className="px-6 py-4 border-t border-line flex items-center justify-end gap-2 shrink-0 bg-surface-2/30">
                    {pending ? (
                        <>
                            <button onClick={() => setPending(null)} className="px-4 py-2 rounded-md text-[13px] font-medium text-ink-2 border border-line bg-surface hover:bg-surface-2 transition-colors">
                                Назад
                            </button>
                            <button
                                onClick={handleConfirmPending}
                                disabled={isSaving}
                                className="px-4 py-2 rounded-md text-[13px] font-semibold bg-ink text-bg hover:bg-ink/90 disabled:opacity-50 transition-colors"
                            >
                                {isSaving ? 'Сохранение…' : 'Подтвердить и сохранить'}
                            </button>
                        </>
                    ) : (
                        <>
                            <button onClick={onClose} className="px-4 py-2 rounded-md text-[13px] font-medium text-ink-2 border border-line bg-surface hover:bg-surface-2 transition-colors">
                                Отмена
                            </button>
                            <button
                                onClick={handleSubmit}
                                disabled={!canSubmit}
                                className="px-4 py-2 rounded-md text-[13px] font-semibold bg-ink text-bg hover:bg-ink/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                            >
                                {isSaving ? 'Сохранение…' : (isEditing ? 'Сохранить изменения' : 'Создать документ')}
                            </button>
                        </>
                    )}
                </div>
            </motion.div>
        </div>
    );
}

// ───────────────────────── модалка платежа («Доплата по счету») ─────────────────────────

export function PaymentModal({ doc: document, expenses, editingPayment, labelOf, onClose, onSave }: {
    doc: PaymentDocument;
    expenses: Expense[];
    /** Если задан — правим существующий платёж, а не добавляем доплату. */
    editingPayment: PaymentDocumentPayment | null;
    labelOf: (materialId?: string) => string;
    onClose: () => void;
    onSave: (payment: PaymentDocumentPayment) => void | Promise<void>;
}) {
    const isEditing = !!editingPayment;
    const maxPercent = getRemainingPercent(document, editingPayment?.id);
    const total = getDocumentTotal(document);
    const paid = getPaidTotal(document, expenses);
    const paidPercent = getPaidPercent(paid, total);

    const [date, setDate] = useState(editingPayment?.date || todayYMD());
    const [pa, setPa] = useState<PercentAmountValue>({ percent: editingPayment?.percent ?? maxPercent, amount: editingPayment?.amount, valid: true });
    const [isSaving, setIsSaving] = useState(false);

    const percentValid = pa.valid && maxPercent > 0;
    const canSubmit = !!date && percentValid && !isSaving;

    // Что будет зафиксировано — считаем теми же функциями, что и при сохранении.
    const preview = useMemo(() => {
        if (!percentValid) return [];
        const payment: PaymentDocumentPayment = { id: editingPayment?.id || 'new-payment', date, percent: pa.percent, amount: pa.amount };
        const payments = editingPayment
            ? document.payments.map(p => (p.id === editingPayment.id ? payment : p))
            : [...document.payments, payment];
        return reconcileDocumentOperations({ ...document, payments }, expenses, labelOf).changes
            .filter(c => c.kind !== 'remove');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [percentValid, pa, date]);

    const handleSubmit = async () => {
        if (!canSubmit) return;
        setIsSaving(true);
        try {
            await onSave({ id: editingPayment?.id || crypto.randomUUID(), date, percent: pa.percent, amount: pa.amount });
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 overflow-y-auto">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} className="fixed inset-0 bg-ink/40 backdrop-blur-sm" />
            <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 12 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 12 }}
                className="relative w-full max-w-lg bg-surface border border-line rounded-2xl shadow-[0_24px_48px_-12px_rgba(48,42,28,0.28)] flex flex-col my-auto max-h-[90vh] overflow-hidden"
            >
                <div className="px-6 py-4 border-b border-line flex items-center justify-between shrink-0">
                    <h2 className="font-serif text-[20px] font-medium text-ink leading-tight">
                        {isEditing ? 'Изменить платёж по счёту' : 'Доплата по счету'}
                    </h2>
                    <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-full text-ink-3 hover:bg-surface-2 hover:text-ink transition-colors">
                        <X size={16} />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-6 space-y-5 custom-scrollbar">
                    <div>
                        <label className={labelClass}>Платёжный документ</label>
                        <input value={document.name} disabled className={inputClass} />
                    </div>

                    <div className="rounded-md bg-surface-2 border border-line px-3 py-2.5 text-[12px] text-ink-3 leading-relaxed">
                        По счёту {formatMoney(total)} ₽ оплачено {formatMoney(paid)} ₽ ({formatPercent(paidPercent)}).
                        {' '}Можно внести ещё до <span className="font-semibold text-ink">{formatPercentShort(maxPercent)} %</span> ({formatMoney(round2((total * maxPercent) / 100))} ₽).
                    </div>

                    <div className="w-[150px]">
                        <label className={labelClass}>Дата платежа</label>
                        <DatePicker value={date} onChange={setDate} variant="compact" className="[&_input]:h-9" />
                    </div>

                    {maxPercent <= 0 ? (
                        <p className="text-[11.5px] text-[#9B3F54]">Счёт оплачен полностью — вносить больше нечего</p>
                    ) : (
                        <PercentAmountFields
                            total={total}
                            maxPercent={maxPercent}
                            initialPercent={editingPayment?.percent ?? maxPercent}
                            initialAmount={editingPayment?.amount}
                            onChange={setPa}
                        />
                    )}

                    {preview.length > 0 && (
                        <div>
                            <label className={labelClass}>По материалам будет зафиксировано</label>
                            <ul className="space-y-1.5">
                                {preview.map((c, i) => (
                                    <li key={i} className="flex items-start justify-between gap-3 text-[12px] text-ink leading-snug">
                                        <span className="min-w-0 break-words">{c.label.split(' — ')[0]}</span>
                                        <span className="font-mono font-semibold tabular-nums shrink-0">
                                            {c.kind === 'update'
                                                ? `${formatMoney(c.oldAmount || 0)} → ${formatMoney(c.newAmount || 0)} ₽`
                                                : `${formatMoney(c.newAmount || 0)} ₽`}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>

                <div className="px-6 py-4 border-t border-line flex items-center justify-end gap-2 shrink-0 bg-surface-2/30">
                    <button onClick={onClose} className="px-4 py-2 rounded-md text-[13px] font-medium text-ink-2 border border-line bg-surface hover:bg-surface-2 transition-colors">
                        Отмена
                    </button>
                    <button
                        onClick={handleSubmit}
                        disabled={!canSubmit}
                        className="px-4 py-2 rounded-md text-[13px] font-semibold bg-ink text-bg hover:bg-ink/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    >
                        {isSaving ? 'Сохранение…' : (isEditing ? 'Сохранить изменения' : 'Зафиксировать доплату')}
                    </button>
                </div>
            </motion.div>
        </div>
    );
}

// ───────────────────────── вид «по документам» ─────────────────────────

export const NO_DOCUMENT_ID = '__no_document__';

type TypeFilter = 'all' | 'income' | 'expense';

export function PaymentDocumentsView({
                                         expenses, documents, labelOf, canEdit, selectedId, onSelect, headerActions, viewSwitch,
                                         onEditDocument, onDeleteDocument, onAddPayment, onEditPayment, onDeletePayment, onEditOperation,
                                     }: {
    expenses: Expense[];
    documents: PaymentDocument[];
    labelOf: (materialId?: string) => string;
    canEdit: boolean;
    selectedId: string | null;
    onSelect: (id: string | null) => void;
    headerActions: React.ReactNode;
    viewSwitch: React.ReactNode;
    onEditDocument: (id: string) => void;
    onDeleteDocument: (id: string) => void;
    onAddPayment: (id: string) => void;
    onEditPayment: (docId: string, paymentId: string) => void;
    onDeletePayment: (docId: string, paymentId: string) => void;
    onEditOperation: (expenseId: string) => void;
}) {
    const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
    const actualOps = expenses.filter(e => (e.type || 'actual') === 'actual');
    const noDocOps = actualOps.filter(e => !e.paymentDocumentId);

    const rows = documents
        .filter(d => typeFilter === 'all' || d.type === typeFilter)
        .slice()
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const selectedDoc = selectedId && selectedId !== NO_DOCUMENT_ID ? documents.find(d => d.id === selectedId) || null : null;
    const showNone = selectedId === NO_DOCUMENT_ID;

    const noDocIncome = round2(noDocOps.filter(e => e.operationType === 'income').reduce((s, e) => s + (e.amount || 0), 0));
    const noDocExpense = round2(noDocOps.filter(e => (e.operationType || 'expense') === 'expense').reduce((s, e) => s + (e.amount || 0), 0));

    const statusBadge = (paidPct: number) => {
        if (paidPct > 100.0001) return <span className="rounded-full bg-[#9B3F54]/10 px-2 py-0.5 text-[10.5px] font-semibold text-[#9B3F54]">Переплата</span>;
        if (paidPct >= 99.9999) return <span className="rounded-full bg-[#2f5e3f]/10 px-2 py-0.5 text-[10.5px] font-semibold text-[#2f5e3f]">Оплачен</span>;
        if (paidPct <= 0) return <span className="rounded-full bg-[#8A8574]/10 px-2 py-0.5 text-[10.5px] font-semibold text-[#8A8574]">Не оплачен</span>;
        return <span className="rounded-full bg-[#B48444]/10 px-2 py-0.5 text-[10.5px] font-semibold text-[#B48444]">{formatPercent(paidPct)}</span>;
    };

    const typeChip = (t: 'income' | 'expense') => (
        <span className={cn('rounded-md px-1.5 py-0.5 text-[10px] font-semibold', t === 'income' ? 'bg-[#2f5e3f]/10 text-[#2f5e3f]' : 'bg-[#9B3F54]/10 text-[#9B3F54]')}>
            {t === 'income' ? 'Поступление' : 'Расход'}
        </span>
    );

    return (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-5 items-start">
            <div className="xl:col-span-3 overflow-hidden rounded-[18px] border border-[#DED8CC] bg-[#F8F3E9] shadow-[0_1px_0_rgba(48,42,28,0.04),0_1px_3px_rgba(48,42,28,0.08)]">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DED8CC] px-4 py-3">
                    <div className="flex items-center gap-3">
                        <h3 className="font-display text-[15px] font-medium leading-tight text-[#302A1C]">Платёжные документы</h3>
                        {viewSwitch}
                    </div>
                    {headerActions}
                </div>

                <div className="flex items-center gap-1.5 border-b border-[#DED8CC] px-4 py-2">
                    {([['all', 'Все'], ['income', 'Поступления'], ['expense', 'Расходы']] as [TypeFilter, string][]).map(([k, label]) => (
                        <button
                            key={k}
                            type="button"
                            onClick={() => setTypeFilter(k)}
                            className={cn(
                                'h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors',
                                typeFilter === k ? 'bg-[#302A1C] text-white' : 'text-[#6B6555] hover:bg-[#EFE7D7]'
                            )}
                        >
                            {label}
                        </button>
                    ))}
                </div>

                <div className="overflow-x-auto">
                    <table className="w-full min-w-[620px] border-collapse text-left">
                        <thead>
                        <tr className="border-b border-[#DED8CC] bg-[#F8F3E9]">
                            <th className="px-4 py-2.5 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-[#8A8574]">Документ</th>
                            <th className="px-4 py-2.5 text-[8.5px] font-semibold uppercase tracking-[0.16em] text-[#8A8574]">Дата</th>
                            <th className="px-4 py-2.5 text-right text-[8.5px] font-semibold uppercase tracking-[0.16em] text-[#8A8574]">По счёту</th>
                            <th className="px-4 py-2.5 text-right text-[8.5px] font-semibold uppercase tracking-[0.16em] text-[#8A8574]">Оплачено</th>
                            <th className="px-4 py-2.5 text-center text-[8.5px] font-semibold uppercase tracking-[0.16em] text-[#8A8574]">Файлы</th>
                        </tr>
                        </thead>
                        <tbody className="divide-y divide-[#DED8CC] bg-[#FBF8F2]/50">
                        {rows.map(d => {
                            const total = getDocumentTotal(d);
                            const paid = getPaidTotal(d, expenses);
                            const pct = getPaidPercent(paid, total);
                            const paidByMat = getPaidByMaterial(d, expenses);
                            const color = d.type === 'income' ? '#2f5e3f' : '#9B3F54';
                            const isSelected = selectedId === d.id;
                            return (
                                <React.Fragment key={d.id}>
                                    {/* Строка документа — выделена цветом, как заголовок группы материала */}
                                    <tr
                                        onClick={() => onSelect(d.id)}
                                        className={cn('cursor-pointer transition-colors', isSelected ? 'bg-[#E6D7AE]' : 'bg-[#EFE4C8] hover:bg-[#EADCB8]')}
                                    >
                                        <td className="px-4 py-2.5">
                                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                                <span className="text-[12.5px] font-bold text-[#4A3B1E] break-words">{d.name}</span>
                                                {typeChip(d.type)}
                                                {statusBadge(pct)}
                                            </div>
                                        </td>
                                        <td className="px-4 py-2.5 text-[11.5px] font-medium tabular-nums text-[#6B5B3A]">{formatDateRu(d.date)}</td>
                                        <td className="px-4 py-2.5 text-right font-mono text-[12.5px] font-bold tabular-nums text-[#4A3B1E] whitespace-nowrap">{formatMoney(total)} ₽</td>
                                        <td className="px-4 py-2.5 text-right font-mono text-[12.5px] font-bold tabular-nums whitespace-nowrap" style={{ color }}>
                                            {formatMoney(paid)} ₽
                                        </td>
                                        <td className="px-4 py-2.5 text-center">
                                            {d.receipts && d.receipts.length > 0 ? (
                                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#6B5B3A]"><Paperclip size={12} /> {d.receipts.length}</span>
                                            ) : (
                                                <span className="text-[11px] text-[#B8AE9A]">—</span>
                                            )}
                                        </td>
                                    </tr>
                                    {/* Содержимое счёта: материалы с отступом, исходная и фактическая суммы */}
                                    {d.lines.map(line => (
                                        <tr
                                            key={line.id}
                                            onClick={() => onSelect(d.id)}
                                            className={cn('cursor-pointer transition-colors', isSelected ? 'bg-white' : 'hover:bg-white/60')}
                                        >
                                            <td className="py-2.5 pl-7 pr-4 text-[12px] text-[#302A1C] break-words">{labelOf(line.materialId)}</td>
                                            <td className="px-4 py-2.5" />
                                            <td className="px-4 py-2.5 text-right font-mono text-[12px] tabular-nums text-[#8A8574] whitespace-nowrap">{formatMoney(line.amount)} ₽</td>
                                            <td className="px-4 py-2.5 text-right font-mono text-[12px] font-bold tabular-nums whitespace-nowrap" style={{ color }}>
                                                {formatMoney(paidByMat[line.materialId] || 0)} ₽
                                            </td>
                                            <td className="px-4 py-2.5" />
                                        </tr>
                                    ))}
                                </React.Fragment>
                            );
                        })}

                        {noDocOps.length > 0 && typeFilter === 'all' && (
                            <tr
                                onClick={() => onSelect(NO_DOCUMENT_ID)}
                                className={cn('cursor-pointer transition-colors', showNone ? 'bg-white' : 'hover:bg-white/60')}
                            >
                                <td className="px-4 py-3" colSpan={2}>
                                    <span className="text-[12.5px] font-medium italic text-[#6B6555]">Без платёжного документа</span>
                                    <p className="mt-0.5 text-[11px] text-[#8A8574]">Операций: {noDocOps.length}</p>
                                </td>
                                <td className="px-4 py-3 text-right text-[11px] text-[#8A8574]" colSpan={3}>
                                    {noDocIncome > 0 && <span className="mr-3 font-mono font-semibold text-[#2f5e3f]">+{formatMoney(noDocIncome)} ₽</span>}
                                    {noDocExpense > 0 && <span className="font-mono font-semibold text-[#9B3F54]">−{formatMoney(noDocExpense)} ₽</span>}
                                </td>
                            </tr>
                        )}

                        {rows.length === 0 && noDocOps.length === 0 && (
                            <tr>
                                <td colSpan={5} className="px-4 py-10 text-center">
                                    <p className="text-[12px] font-medium text-[#8A8574]">Платёжных документов пока нет</p>
                                </td>
                            </tr>
                        )}
                        {rows.length === 0 && noDocOps.length > 0 && documents.length === 0 && (
                            <tr>
                                <td colSpan={5} className="px-4 py-4 text-center">
                                    <p className="text-[11.5px] text-[#8A8574]">Нажмите «Платёжный документ», чтобы завести первый счёт</p>
                                </td>
                            </tr>
                        )}
                        </tbody>
                    </table>
                </div>
            </div>

            <div className="xl:col-span-2 rounded-[18px] border border-[#DED8CC] bg-[#F8F3E9] p-5 shadow-[0_1px_0_rgba(48,42,28,0.04),0_1px_3px_rgba(48,42,28,0.08)]">
                {selectedDoc ? (
                    <DocumentPanel
                        doc={selectedDoc}
                        expenses={expenses}
                        labelOf={labelOf}
                        canEdit={canEdit}
                        typeChip={typeChip(selectedDoc.type)}
                        statusBadge={statusBadge}
                        onEdit={() => onEditDocument(selectedDoc.id)}
                        onDelete={() => onDeleteDocument(selectedDoc.id)}
                        onAddPayment={() => onAddPayment(selectedDoc.id)}
                        onEditPayment={(pid) => onEditPayment(selectedDoc.id, pid)}
                        onDeletePayment={(pid) => onDeletePayment(selectedDoc.id, pid)}
                        onEditOperation={onEditOperation}
                    />
                ) : showNone ? (
                    <div>
                        <p className="mb-3 text-[13px] font-semibold text-[#302A1C]">Операции без платёжного документа</p>
                        <ul className="divide-y divide-[#DED8CC]">
                            {noDocOps.slice().sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).map(e => (
                                <li
                                    key={e.id}
                                    onClick={() => canEdit && onEditOperation(e.id)}
                                    className={cn('flex items-start justify-between gap-3 py-2.5', canEdit && 'cursor-pointer hover:bg-white/60')}
                                >
                                    <div className="min-w-0">
                                        <p className="text-[12.5px] font-medium text-[#302A1C] truncate">{e.operationType === 'income' ? 'Поступление' : (e.category || 'Без категории')}</p>
                                        <p className="text-[11px] text-[#8A8574] break-words">{formatDateRu(e.date)}{e.materialId ? ` · ${labelOf(e.materialId)}` : ''}</p>
                                    </div>
                                    <span className="shrink-0 font-mono text-[12.5px] font-bold tabular-nums" style={{ color: e.operationType === 'income' ? '#2f5e3f' : '#9B3F54' }}>
                                        {formatMoney(e.amount)} ₽
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : (
                    <div className="flex h-[260px] flex-col items-center justify-center text-center">
                        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#EFE7D7] text-[#B8AE9A]">
                            <FileText size={22} strokeWidth={1.8} />
                        </div>
                        <p className="text-[12px] font-medium text-[#8A8574]">Выберите документ слева, чтобы увидеть детали</p>
                    </div>
                )}
            </div>
        </div>
    );
}

function DocumentPanel({
                           doc: document, expenses, labelOf, canEdit, typeChip, statusBadge,
                           onEdit, onDelete, onAddPayment, onEditPayment, onDeletePayment, onEditOperation,
                       }: {
    doc: PaymentDocument;
    expenses: Expense[];
    labelOf: (materialId?: string) => string;
    canEdit: boolean;
    typeChip: React.ReactNode;
    statusBadge: (pct: number) => React.ReactNode;
    onEdit: () => void;
    onDelete: () => void;
    onAddPayment: () => void;
    onEditPayment: (paymentId: string) => void;
    onDeletePayment: (paymentId: string) => void;
    onEditOperation: (expenseId: string) => void;
}) {
    const total = getDocumentTotal(document);
    const paid = getPaidTotal(document, expenses);
    const paidPct = getPaidPercent(paid, total);
    const paidByMaterial = getPaidByMaterial(document, expenses);
    const manualOps = getManualOperations(document, expenses);
    const remainingPercent = getRemainingPercent(document);
    const ops = getDocumentOperations(document, expenses);
    const color = document.type === 'income' ? '#2f5e3f' : '#9B3F54';

    return (
        <div className="space-y-4">
            <div>
                <div className="flex flex-wrap items-center gap-2">
                    <h4 className="break-words text-[15px] font-semibold text-[#302A1C]">{document.name}</h4>
                    {typeChip}
                    {statusBadge(paidPct)}
                </div>
                <p className="mt-1 text-[11.5px] text-[#8A8574]">
                    {formatDateRu(document.date)}
                    {document.type === 'expense' && document.category ? ` · ${document.category}` : ''}
                </p>
            </div>

            {canEdit && (
                <div className="flex flex-wrap gap-2">
                    <button
                        type="button"
                        onClick={onAddPayment}
                        disabled={remainingPercent <= 0}
                        title={remainingPercent <= 0 ? 'Счёт оплачен полностью' : undefined}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#302A1C] px-3 text-[11.5px] font-semibold text-white transition-colors hover:bg-[#443c27] disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                        <Plus size={13} /> Доплата по счету
                    </button>
                    <button
                        type="button"
                        onClick={onEdit}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#DED8CC] bg-white px-3 text-[11.5px] font-medium text-[#302A1C] transition-colors hover:bg-[#F3EDE0]"
                    >
                        <Pencil size={12} /> Редактировать
                    </button>
                    <button
                        type="button"
                        onClick={onDelete}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#DED8CC] bg-white px-3 text-[11.5px] font-medium text-[#9B3F54] transition-colors hover:bg-[#9B3F54]/5"
                    >
                        <Trash2 size={12} /> Удалить
                    </button>
                </div>
            )}

            <div>
                <p className={cn(labelClass, 'mb-2')}>Материалы</p>
                <div className="overflow-hidden rounded-lg border border-[#DED8CC] bg-[#FBF8F2]">
                    <table className="w-full border-collapse text-left">
                        <thead>
                        <tr className="border-b border-[#DED8CC]">
                            <th className="px-3 py-2 text-[8.5px] font-semibold uppercase tracking-[0.14em] text-[#8A8574]">Материал</th>
                            <th className="px-2 py-2 text-right text-[8.5px] font-semibold uppercase tracking-[0.14em] text-[#8A8574]">По счёту</th>
                            <th className="px-2 py-2 text-right text-[8.5px] font-semibold uppercase tracking-[0.14em] text-[#8A8574]">Оплачено</th>
                            <th className="px-3 py-2 text-right text-[8.5px] font-semibold uppercase tracking-[0.14em] text-[#8A8574]">%</th>
                        </tr>
                        </thead>
                        <tbody className="divide-y divide-[#DED8CC]">
                        {document.lines.map(line => {
                            const p = paidByMaterial[line.materialId] || 0;
                            return (
                                <tr key={line.id}>
                                    <td className="px-3 py-2 text-[12px] text-[#302A1C] break-words">{labelOf(line.materialId)}</td>
                                    <td className="px-2 py-2 text-right font-mono text-[12px] tabular-nums text-[#302A1C] whitespace-nowrap">{formatMoney(line.amount)}</td>
                                    <td className="px-2 py-2 text-right font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap" style={{ color }}>{formatMoney(p)}</td>
                                    <td className="px-3 py-2 text-right text-[11.5px] tabular-nums text-[#6B6555] whitespace-nowrap">{formatPercent(getPaidPercent(p, line.amount))}</td>
                                </tr>
                            );
                        })}
                        <tr className="bg-[#F3EDE0]">
                            <td className="px-3 py-2 text-[12px] font-semibold text-[#302A1C]">Итого</td>
                            <td className="px-2 py-2 text-right font-mono text-[12px] font-bold tabular-nums text-[#302A1C] whitespace-nowrap">{formatMoney(total)}</td>
                            <td className="px-2 py-2 text-right font-mono text-[12px] font-bold tabular-nums whitespace-nowrap" style={{ color }}>{formatMoney(paid)}</td>
                            <td className="px-3 py-2 text-right text-[11.5px] font-semibold tabular-nums text-[#302A1C] whitespace-nowrap">{formatPercent(paidPct)}</td>
                        </tr>
                        </tbody>
                    </table>
                </div>
                <p className="mt-1.5 text-[11px] text-[#8A8574]">Осталось оплатить: {formatMoney(Math.max(0, round2(total - paid)))} ₽</p>
            </div>

            <div>
                <p className={cn(labelClass, 'mb-2')}>Платежи</p>
                {document.payments.length === 0 ? (
                    <p className="text-[11.5px] text-[#8A8574]">Платежей нет</p>
                ) : (
                    <ul className="divide-y divide-[#DED8CC] rounded-lg border border-[#DED8CC] bg-[#FBF8F2]">
                        {document.payments.map(p => {
                            const sum = round2(ops.filter(e => e.paymentId === p.id).reduce((s, e) => s + (e.amount || 0), 0));
                            return (
                                <li key={p.id} className="group flex items-center justify-between gap-3 px-3 py-2">
                                    <div className="min-w-0">
                                        <p className="text-[12.5px] font-medium text-[#302A1C]">{getPaymentLabel(document, p)}</p>
                                        <p className="text-[11px] text-[#8A8574]">{formatDateRu(p.date)}</p>
                                    </div>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        <span className="font-mono text-[12.5px] font-bold tabular-nums" style={{ color }}>{formatMoney(sum)} ₽</span>
                                        {canEdit && (
                                            <>
                                                <button type="button" onClick={() => onEditPayment(p.id)} className="rounded-md p-1 text-[#8A8574] transition-colors hover:bg-[#EFE7D7] hover:text-[#302A1C]" title="Изменить платёж">
                                                    <Pencil size={12} />
                                                </button>
                                                <button type="button" onClick={() => onDeletePayment(p.id)} className="rounded-md p-1 text-[#8A8574] transition-colors hover:bg-[#9B3F54]/8 hover:text-[#9B3F54]" title="Удалить платёж">
                                                    <Trash2 size={12} />
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </div>

            {manualOps.length > 0 && (
                <div>
                    <p className={cn(labelClass, 'mb-2')}>Внесено вручную</p>
                    <ul className="divide-y divide-[#DED8CC] rounded-lg border border-[#DED8CC] bg-[#FBF8F2]">
                        {manualOps.map(e => (
                            <li
                                key={e.id}
                                onClick={() => canEdit && onEditOperation(e.id)}
                                className={cn('flex items-start justify-between gap-3 px-3 py-2', canEdit && 'cursor-pointer hover:bg-white/60')}
                            >
                                <div className="min-w-0">
                                    <p className="text-[12px] text-[#302A1C] break-words">{labelOf(e.materialId)}</p>
                                    <p className="text-[11px] text-[#8A8574]">{formatDateRu(e.date)}</p>
                                </div>
                                <span className="shrink-0 font-mono text-[12.5px] font-bold tabular-nums" style={{ color }}>{formatMoney(e.amount)} ₽</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <div>
                <p className={cn(labelClass, 'mb-2')}>Документы</p>
                {document.receipts && document.receipts.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                        {document.receipts.map(r => (
                            <div key={r.id} className="flex items-center gap-2.5 rounded-md border border-[#DED8CC] bg-[#FBF8F2] px-3 py-2">
                                <FileText size={14} className="shrink-0 text-[#8A8574]" />
                                <span className="min-w-0 flex-1 truncate text-[12px] text-[#302A1C]">{r.fileName}</span>
                                <a href={r.driveFileLink} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium text-ochre hover:underline">
                                    <ExternalLink size={11} /> Открыть
                                </a>
                            </div>
                        ))}
                    </div>
                ) : (
                    <p className="text-[11.5px] text-[#8A8574]">Файлов нет{canEdit ? ' — их можно добавить через «Редактировать»' : ''}</p>
                )}
            </div>
        </div>
    );
}