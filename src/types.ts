export interface Company {
    id: string;
    name: string;
    managerId: string;
    /** Тип компании — Заказчик/Поставщик/Производитель/«Юр лицо для продажи»/... */
    companyType?: string;
    /** Адрес — нужен, например, для реквизитов юр. лица в печатной форме КП */
    address?: string;
    /** ИНН/КПП одной строкой, как в реквизитах — например "ИНН 1655466404, КПП 165501001" */
    innKpp?: string;
    /** ОГРН/ОКПО одной строкой — например "ОГРН 1211124578062, ОКПО 51326571" */
    ogrnOkpo?: string;
    /** Банковские реквизиты одной строкой: расчётный счёт, банк, к/с, БИК */
    bankDetails?: string;
    /** Генеральный директор (ФИО) */
    directorName?: string;
    /** Телефон директора */
    directorPhone?: string;
    /**
     * Логотип компании (для юр. лица для продажи — печатается в шапке КП по плейсхолдеру
     * {{COMPANY_LOGO}}). Хранится ТОЛЬКО ID файла на Google Диске, как у фото материала;
     * сама картинка лежит на Диске. Формат — PNG или JPG.
     */
    logoDriveFileId?: string;
}

export interface Contact {
    id: string;
    companyId: string;
    name: string;
    position: string;
    phone: string;
    createdAt: any;
}

export interface StakeholderGroup {
    companyId?: string;
    companyName: string;
    contactIds: string[];
}

export interface ResourceItem {
    id: string;
    name: string;
    quantity: number;
}

/** Документ-подтверждение расхода, хранится на Google Drive — здесь только ссылка. */
export interface ExpenseReceiptFile {
    id: string;
    driveFileId: string;
    driveFileLink: string;
    fileName: string;
}

export interface Expense {
    id: string;
    /** Пусто у автоматически создаваемых плановых расходов — дата им не присуща. */
    date: string;
    category: string;
    categoryId?: string;
    amount: number;
    description?: string;
    /** % от прибыли — только для категории "Бонус менеджера", где сумма считается автоматически. */
    managerPercent?: number;
    receipts?: ExpenseReceiptFile[];
    /**
     * "planned" — создаётся и обновляется ТОЛЬКО автоматически, при сохранении/удалении
     * материала проекта (см. lib/plannedExpenses.ts) — пользователь через форму расхода
     * может завести только "actual". Записи без явного значения (старые, до этой
     * доработки) везде трактуются как "actual".
     */
    type: 'planned' | 'actual';
    /** Ссылка на позицию сметы (ProjectMaterial.id) по данному проекту, к которой относится расход. */
    materialId?: string;
    /**
     * Только для type: "actual" — ссылка на плановый расход (Expense.id с type "planned"),
     * по которому фиксируется факт. Один плановый расход может иметь несколько
     * фактических (например, план на 10 перевозок — 10 отдельных фактических записей).
     */
    plannedExpenseId?: string;
    /**
     * "expense" (по умолчанию — в т.ч. для всех старых записей без явного значения)
     * или "income" — поступление денежных средств от заказчика. Заполняется
     * АВТОМАТИЧЕСКИ в зависимости от того, какая кнопка была нажата ("Расход" или
     * "Поступление") — на самой форме этого поля нет. Используется при подсчёте
     * итоговых карточек, чтобы поступления не примешивались к расходам (и наоборот):
     * см. lib/financeCalculations.ts. Плановые записи (type: "planned") всегда
     * "expense" — планового поступления как понятия в системе не существует.
     */
    operationType?: 'expense' | 'income';
    /**
     * Ссылка на платёжный документ (счёт) проекта — FinanceData.paymentDocuments[].id.
     * Необязательная: старые операции и операции без счёта работают как раньше.
     * Файлы подтверждающих документов у операции со счётом хранятся у самого счёта
     * (PaymentDocument.receipts), а не у операции.
     */
    paymentDocumentId?: string;
    /**
     * Заполнено ТОЛЬКО у операций, которые создала/ведёт система по платежу счёта
     * (PaymentDocumentPayment.id): их сумма = исходная сумма строки счёта × % платежа
     * и пересчитывается при правке счёта. Операции со ссылкой на счёт, но БЕЗ paymentId —
     * ручные (внесены через форму расхода/поступления): их сумма фиксирована.
     */
    paymentId?: string;
}

/** Строка платёжного документа — материал проекта и ИСХОДНАЯ сумма по нему (как в счёте). */
export interface PaymentDocumentLine {
    id: string;
    /** ProjectMaterial.id. В одном документе материал встречается не более одного раза. */
    materialId: string;
    /** Исходная сумма по счёту, ₽ (с копейками). НДС отдельно не выделяется. */
    amount: number;
}

/** Платёж по счёту: предоплата (первый) или доплата — целый % от исходных сумм строк. */
export interface PaymentDocumentPayment {
    id: string;
    /** Дата платежа (ГГГГ-ММ-ДД) — становится датой созданных им операций. */
    date: string;
    /** Процент от исходной суммы каждой строки (может быть дробным, до 100). */
    percent: number;
    /**
     * Общая сумма платежа, если её ввели вручную (процент тогда вычислен из неё).
     * Нужна, чтобы суммы по строкам в точности давали введённое число до копейки.
     */
    amount?: number;
}

/**
 * Платёжный документ проекта (счёт, накладная…). Хранится внутри finance проекта —
 * в том же документе Firestore, что и операции, поэтому правка счёта и пересчёт его
 * операций сохраняются одной записью (без рассинхрона).
 */
export interface PaymentDocument {
    id: string;
    /** Уникально в рамках проекта (без учёта регистра и лишних пробелов). */
    name: string;
    /** "income" — поступление от заказчика, "expense" — оплата поставщику. Не меняется после создания. */
    type: 'income' | 'expense';
    /** Дата документа = дата первого платежа. */
    date: string;
    /** Вид расхода (один на весь документ) — только для type "expense". */
    category?: string;
    categoryId?: string;
    lines: PaymentDocumentLine[];
    payments: PaymentDocumentPayment[];
    /** Подтверждающие файлы на Google Диске — общие на весь документ. */
    receipts?: ExpenseReceiptFile[];
}

export interface DirectoryItem {
    id: string;
    name: string;
}

export interface ExpenseCategory extends DirectoryItem {}

/** Вид товара (справочник) — например "Кирпич", "Керамогранит". Заводится ТОЛЬКО
 * через раздел «Справочники»; на форме материала — строго выбор из существующих,
 * без возможности создать новый прямо там (в отличие от большинства других полей),
 * так как на конкретные виды товара завязана бизнес-логика (см. MaterialsTab —
 * специальная раскладка формы и расчёт количества для вида "Кирпич"). */
export interface ProductType extends DirectoryItem {}

export interface Material extends DirectoryItem {
    /**
     * Вид товара — ТОЛЬКО ссылка на справочник ProductType (id). Название сюда
     * намеренно НЕ дублируется (раньше было поле productTypeName) — переименование
     * вида товара в справочнике должно сразу отражаться везде, где он используется
     * (в том числе в логике формы материала, которая по названию вида товара решает,
     * показывать ли расчёт по м²/поддонам) — со скопированной строкой это работало
     * только после того, как каждый материал вручную пересохраняли.
     */
    productTypeId?: string;
    /** Характеристики — например "1 НФ 250*120*65мм, Цвет: PATINA GREEN BROWN..." */
    characteristics?: string;
    /** Производитель — ТОЛЬКО ссылка на companies (id), по той же причине, что и вид товара выше. */
    manufacturerId?: string;
    /** Единица измерения — ТОЛЬКО ссылка на справочник Unit (id). При выборе материала в карточке
     * проекта название единицы подставляется в «Ед. изм.» автоматически (можно поменять вручную). */
    unitId?: string;
    /** Кол-во штук в 1 м² — используется для пересчёта м²↔шт для видов товара типа "Кирпич" */
    qtyPerM2?: number;
    /** Кол-во штук в поддоне — используется для расчёта количества поддонов */
    qtyPerPallet?: number;
    /** Кол-во поддонов в одной машине — по нему в материале проекта считается количество машин. */
    palletsPerTruck?: number;
    /**
     * Фото материала (для вида товара "кирпич"), используется в КП. Хранится на
     * Google Drive (не в Firebase Storage — бесплатный тариф Storage не позволяет
     * хранить файлы) — здесь только ID файла на Диске, сама картинка лежит в папке,
     * которую пользователь готовит заранее и расшаривает всем, кто формирует КП.
     */
    photoDriveFileId?: string;
}
export interface Unit extends DirectoryItem {}

/** Валюта (справочник). Заводится ТОЛЬКО через раздел «Справочники» — на форме
 * материала это строго выбор из существующих, без создания "на лету". Название
 * (name) — ровно то, что будет напечатано в КП как обозначение валюты (например
 * "USD", "EUR" или "долл. США") — вводить его стоит в том виде, в каком его
 * хотят видеть в документе. */
export interface Currency extends DirectoryItem {}
export interface Driver extends DirectoryItem {
    phone?: string;
}
export interface Carrier extends DirectoryItem {
    contactPerson?: string;
    phone?: string;
    email?: string;
}

export interface FinanceData {
    contractSum: number;
    managerPercentage: number;
    expenses: Expense[];
    /** Платёжные документы (счета) проекта. У старых проектов поля нет — трактуется как пустой список. */
    paymentDocuments?: PaymentDocument[];
}

export interface Shipment {
    id: string;
    docType: 'upd' | 'act';
    incomingUPD: string;
    outgoingUPD: string;
    scanSentToAccounting: boolean | 'yes' | 'no' | 'empty';
    poaNumber: string;
    poaDate: string;
    autoNumber: string;
    carrierId: string;
    carrierName: string;
    loadingDate: string;
    unloadingDate: string;
    driverId: string;
    driverName: string;
    materialId?: string;
    materialName: string;
    quantity: number;
    carryingCost: number;
    totalCarryingCost: number;
    carrierInvoice: string;
    carrierUPD: string;
    createdAt?: any;
    /**
     * ID автоматически созданного фактического расхода "Транспорт" по этой отгрузке
     * (Expense.id в finance.expenses) — проставляется один раз, как только расход
     * удалось создать (нужна фактическая отгрузка — заполненный incomingUPD — и
     * ненулевая стоимость перевозки в доверенности). Пока стоимость перевозки в
     * доверенности не заполнена, это поле остаётся пустым — и именно по его
     * отсутствию (а не по факту заполнения incomingUPD) определяется, нужно ли ещё
     * попытаться создать расход: сохранение самой отгрузки ИЛИ сохранение доверенности
     * (если стоимость перевозки проставили туда позже) — оба места проверяют это поле,
     * что гарантированно исключает задвоение расхода независимо от порядка действий.
     */
    transportExpenseId?: string;
}

/**
 * Позиция сметы (материал проекта). Помимо самого товара хранит полный набор
 * данных для расчёта закупа, продажи, услуг (дизайнер/ГенПодрядчик/транспорт)
 * и итоговой маржи по формулам ТЗ — см. lib/materialFinance.ts, где считаются
 * все производные суммы (эти поля НЕ хранятся, а вычисляются на лету).
 *
 * Поле salePrice — источник истины для цены продажи; markupPercent (% накрутки)
 * нигде не хранится, а всегда пересчитывается из purchasePrice/salePrice —
 * это исключает рассинхронизацию между %-полем и ценой при повторном открытии формы.
 */
export interface ProjectMaterial {
    id: string;
    materialId?: string;
    materialName: string;
    /** Дополнительные характеристики материала ИМЕННО в этом проекте (например, размер,
     * изготавливаемый под проект) — в справочник не попадают. */
    extraCharacteristics?: string;
    /**
     * Финальное количество, идущее во все расчёты закупа/продажи (не менялось —
     * для обычных материалов это просто введённое число, для видов товара с
     * расчётом по поддонам (см. quantityPallets) сюда автоматически попадает
     * "количество шт кратно поддону").
     */
    quantity: number;
    unitId?: string;
    unitName: string;
    supplierId?: string;
    supplierName: string;

    /**
     * Поля ниже заполняются только для материалов, у которых в справочнике указан
     * вид товара с расчётом по м²/поддонам (сейчас — "Кирпич"). Хранятся отдельно
     * от quantity, потому что quantity — это уже округлённое под поддон число, и
     * при повторном открытии формы редактирования нужно восстановить именно то,
     * что реально ввёл пользователь, а не обратно вычислять это из quantity.
     */
    quantityM2?: number;        // введённое количество м² (округлено до 1 знака)
    quantityPcsRaw?: number;    // введённое/пересчитанное количество шт ДО округления под поддон
    quantityPallets?: number;   // количество поддонов — фиксируется в момент расчёта (не пересчитывается
    // задним числом, если справочные шт-в-поддоне потом изменятся)

    // Закуп
    purchasePrice: number;        // цена закупа с НДС, за ед.
    purchaseVatPercent: number;   // ставка НДС от закупа, % (по умолчанию 22)

    // Продажа
    salePrice: number;            // цена продажи с НДС, за ед.
    saleVatPercent: number;       // ставка НДС от продажи, % (по умолчанию 22)

    // Услуги
    designerPercent: number;      // % дизайнеру с НДС (по умолчанию 0)
    designerVatPercent: number;   // ставка НДС от вознаграждения дизайнеру, % (по умолчанию 22)
    gcPercent: number;            // % ГенПодрядчику с НДС (по умолчанию 0)
    gcVatPercent: number;         // ставка НДС от вознаграждения ГенПодрядчику, % (по умолчанию 22)
    transportAmount: number;      // транспорт до ТК с НДС, ИТОГО за все машины, ₽ (по умолчанию 0)
    /** Стоимость транспорта за ОДНУ машину с НДС. Если задана, итог transportAmount
     * заполняется автоматически: transportPerTruck × (trucksCount || 1). */
    transportPerTruck?: number;
    /** Количество машин. Считается автоматически (поддоны ÷ поддонов в машине, вверх), если
     * в справочнике материала указано «поддонов в машине», иначе вводится вручную. 0 = не указано. */
    trucksCount?: number;
    transportVatPercent: number;  // ставка НДС от транспорта, % (по умолчанию 22)

    // ── КП в валюте ─────────────────────────────────────────────────────────────
    // Информационные поля ТОЛЬКО для печатной формы КП: вся смета (закуп, продажа,
    // услуги, маржа, налоги, расходы) по-прежнему целиком в рублях, валюта их никак
    // не затрагивает. Хранится то, что вводит человек или что подставилось в поле
    // автоматически (и затем могло быть исправлено вручную); суммы в валюте — производные,
    // считаются на лету (см. lib/materialCurrency.ts).
    /** Включён режим "КП в валюте" — тогда КП по этому материалу печатается в валюте. */
    kpInCurrency?: boolean;
    /** Валюта — ТОЛЬКО ссылка на справочник currencies (id), название не дублируется. */
    currencyId?: string;
    /** Цена закупа с НДС в валюте, за ед. — вводится вручную, необязательна (закупить могут в рублях). */
    purchasePriceCurrency?: number;
    /**
     * Цена продажи с НДС в валюте, за ед. — ОБЯЗАТЕЛЬНА при включённом "КП в валюте".
     * Подставляется автоматически (цена закупа в валюте × накрутка), когда заполнены и
     * цена закупа в валюте, и % накрутки; иначе вводится вручную. Правка вручную НЕ
     * меняет % накрутки — поэтому поле хранится, а не вычисляется на лету.
     */
    salePriceCurrency?: number;
}

/**
 * Доверенность на получение/перевозку груза.
 *
 * Хранится в единой коллекции верхнего уровня `trust_deeds` (не как подколлекция
 * внутри проекта) — так номер доверенности можно сделать сквозным по всей системе,
 * а не только в рамках одного проекта. Связь с проектом — через поле projectId.
 *
 * Уникальность номера (поле number) гарантируется отдельной служебной коллекцией
 * trust_deed_numbers (документ с ID = номеру), которая создаётся/удаляется атомарно
 * вместе с самой доверенностью в транзакции — см. lib/trustDeedNumbering.ts.
 *
 * Поле supplierName сознательно отсутствует: поставщик всегда берётся из материала
 * проекта (ProjectMaterial.supplierName), а не хранится отдельно в доверенности —
 * это раньше приводило к рассинхронизации данных.
 */
export interface TrustDeed {
    id: string;
    projectId: string;
    number: string;
    issueDate: string;
    expiryDate: string;
    supplierId: string;
    customerName: string;
    carrierId: string;
    carrierName: string;
    accountNumber: string;
    accountDate?: string;
    rate: number;
    driverId: string;
    driverName: string;
    driverPassportSeries: string;
    driverPassportNumber: string;
    driverPassportIssuedBy?: string;
    driverPassportIssuedDate?: string;
    materialId: string;
    materialName: string;
    quantity: number;
    /**
     * ID файла на Google Drive, куда была сохранена печатная форма этой доверенности.
     * Заполняется после первой успешной загрузки — при повторной печати используется,
     * чтобы ПЕРЕЗАПИСАТЬ тот же файл (PATCH), а не создать дубликат (POST) на Drive.
     */
    driveFileId?: string;
    /** Прямая ссылка на этот файл на Google Drive (webViewLink) — для постоянной кнопки "Открыть документ" в интерфейсе. */
    driveFileLink?: string;
    createdAt?: any;
    updatedAt?: any;
}

export interface Project {
    id: string;
    name: string;
    address: string;
    client: string; // Legacy field, keeping for compatibility but will use stakeholders.client
    deadline?: any;
    status: 'lead' | 'active' | 'completed' | 'cancelled' | 'in_progress' | 'shipping' | 'done' | 'canceled';
    stakeholders: {
        client?: StakeholderGroup;
        generalContractor?: StakeholderGroup;
        subcontractor?: StakeholderGroup;
        architect?: StakeholderGroup;
    };
    resources: ResourceItem[];
    finance: FinanceData;
    /** Юр. лицо, через которое продаём по этому проекту — компания из справочника с companyType "Юр лицо для продажи" */
    sellerLegalEntityId?: string;
    sellerLegalEntityName?: string;
    /** Папка проекта с документами на Google Drive — документы хранятся там, в CRM только ссылка. */
    driveDocsFolderId?: string;
    driveDocsFolderLink?: string;
    /** Подпапка "Коммерческие предложения" внутри папки документов проекта */
    kpFolderId?: string;
    kpFolderLink?: string;
    materials?: ProjectMaterial[];
    allMaterialsSingleSupplier?: boolean;
    shipments?: Shipment[];
    managerId: string;
    leadManagerId?: string;
    leadManagerName?: string;
    createdAt: any;
    updatedAt: any;
    completedAt?: any;
    actualCompletionDate?: any;
    completed?: any;
}

export interface ProjectTask {
    id: string;
    projectId: string;
    title: string;
    description: string;
    date?: string;
    time?: string;
    dueDate?: any;
    completed: boolean;
    type: 'task' | 'reminder';
    order?: number;
    createdAt?: any;
}

export interface ProjectEvent {
    id: string;
    projectId: string;
    title: string;
    date: any;
    time?: string;
    location?: string;
    type: 'past' | 'planned';
    notes: string;
}

export interface AppUser {
    uid: string;
    email: string;
    displayName: string;
    photoURL: string;
    // New section-based permissions
    accessDashboard: boolean;
    fullProjectAccess: boolean;
    accessDirectories: boolean;
    accessSettings: boolean;
    // Legacy fields (optional compatibility)
    hasFinanceAccess?: boolean;
    projectsAccess?: { [projectId: string]: 'view' | 'edit' };
    financeCode?: string;
    requireFinanceCode?: boolean;
    createdAt?: any;
}