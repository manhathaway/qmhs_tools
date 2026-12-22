import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SALESMEN } from '../data';
import { CA_CENTRAL_CITIES, CA_ZIP_COUNTIES } from '../caZipCounties';
import {
    getEventPipelinesForDate,
    getPipelineItemsAttachedToContact,
    makeRequest,
} from '../services/lacrmApi';
import styles from './Dashboard.module.css';

const PIPELINE_ID = '3533819624848357990560426858357';
const DASHBOARD_CACHE_KEY = `dashboard-jobs-${PIPELINE_ID}-v2`;
const LEGACY_DASHBOARD_CACHE_KEY = `dashboard-jobs-${PIPELINE_ID}-v1`;
const ALL_VALUES = '__all__';
const EMPTY_VALUE = '__empty__';
const INCLUDED_MAIN_STATUSES = ['salewon', 'cancelled', 'canceled'];
const MULTI_SELECT_FILTER_KEYS = new Set(['status', 'region', 'salesperson']);
const NO_COLUMN_FILTER_KEYS = new Set([
    'customer',
    'pipelineItemId',
    'installDate',
    'completionDate',
    'paymentDate',
    'accountingPaymentDate',
    'paymentNotes',
    'balanceDue',
]);
const REGION_HUES = {
    SC: 56,
    CC: 24,
    NC: 275,
    AZ: 0,
};
const REGION_SATURATION = '90%';
const COLUMNS = [
    { key: 'status', label: 'Status' },
    { key: 'region', label: 'Region' },
    { key: 'saleDate', label: 'Date Sold' },
    { key: 'salesperson', label: 'Salesperson' },
    { key: 'amount', label: 'Sale Amount' },
    { key: 'balanceDue', label: 'Balance Due' },
    { key: 'customer', label: 'Customer Name' },
    { key: 'pipelineItemId', label: 'Pipeline' },
    { key: 'installDate', label: 'Est. Install Date' },
    { key: 'completionDate', label: 'Completion Date' },
    { key: 'paymentDate', label: 'Est. Payment Date' },
    { key: 'accountingPaymentDate', label: 'Payment Date' },
    { key: 'paymentType', label: 'Payment Type' },
    { key: 'paymentNotes', label: 'Payment Notes' },
];

const DASHBOARD_PREFERENCES_KEY = `dashboard-preferences-${PIPELINE_ID}-v1`;
const DEFAULT_VISIBLE_COLUMN_KEYS = COLUMNS.map((column) => column.key);

const readDashboardPreferences = () => {
    try {
        const serialized = localStorage.getItem(DASHBOARD_PREFERENCES_KEY);
        if (!serialized) return {};

        const preferences = JSON.parse(serialized);
        if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)) return {};

        const validColumnKeys = new Set(DEFAULT_VISIBLE_COLUMN_KEYS);
        const visibleColumnKeys = Array.isArray(preferences.visibleColumnKeys)
            ? preferences.visibleColumnKeys.filter((key) => validColumnKeys.has(key))
            : DEFAULT_VISIBLE_COLUMN_KEYS;
        const rawColumnFilters = preferences.columnFilters;
        const columnFilters = {};
        if (rawColumnFilters && typeof rawColumnFilters === 'object' && !Array.isArray(rawColumnFilters)) {
            Object.entries(rawColumnFilters).forEach(([key, value]) => {
                if (!validColumnKeys.has(key)) return;
                if (value === null || typeof value === 'string') {
                    columnFilters[key] = value;
                } else if (Array.isArray(value) && value.every((option) => typeof option === 'string')) {
                    columnFilters[key] = value;
                }
            });
        }
        const readRange = (range) => ({
            start: typeof range?.start === 'string' ? range.start : '',
            end: typeof range?.end === 'string' ? range.end : '',
        });
        const readAmountRange = (range) => ({
            min: typeof range?.min === 'string' ? range.min : '',
            max: typeof range?.max === 'string' ? range.max : '',
        });
        const readPresence = (value) => ['all', 'has', 'none'].includes(value) ? value : 'all';

        return {
            visibleColumnKeys,
            search: typeof preferences.search === 'string' ? preferences.search : '',
            columnFilters,
            paymentNotesPresence: readPresence(preferences.paymentNotesPresence),
            paymentNotesContains: typeof preferences.paymentNotesContains === 'string'
                ? preferences.paymentNotesContains
                : '',
            saleDateRange: readRange(preferences.saleDateRange),
            installDateRange: readRange(preferences.installDateRange),
            installDatePresence: readPresence(preferences.installDatePresence),
            completionDateRange: readRange(preferences.completionDateRange),
            completionDatePresence: readPresence(preferences.completionDatePresence),
            paymentDateRange: readRange(preferences.paymentDateRange),
            paymentDatePresence: readPresence(preferences.paymentDatePresence),
            accountingPaymentDateRange: readRange(preferences.accountingPaymentDateRange),
            accountingPaymentDatePresence: readPresence(preferences.accountingPaymentDatePresence),
            amountRange: readAmountRange(preferences.amountRange),
            balanceDueRange: readAmountRange(preferences.balanceDueRange),
            filterLogic: ['and', 'or'].includes(preferences.filterLogic) ? preferences.filterLogic : 'and',
            selectionFilter: ['all', 'selected'].includes(preferences.selectionFilter)
                ? preferences.selectionFilter
                : 'all',
            selectedJobIds: Array.isArray(preferences.selectedJobIds)
                ? preferences.selectedJobIds.filter((id) => typeof id === 'string')
                : [],
        };
    } catch (error) {
        console.error('Unable to read Dashboard preferences:', error);
        return {};
    }
};

const parseCachedJobs = (serialized) => {
    if (!serialized) return [];
    const cached = JSON.parse(serialized);
    return Array.isArray(cached)
        ? cached
            .filter((job) => job && typeof job === 'object' && typeof job.id === 'string')
            .map((job) => ({ ...job }))
        : [];
};

const readCachedJobs = () => {
    try {
        const currentCache = localStorage.getItem(DASHBOARD_CACHE_KEY);
        const cachedJobs = currentCache !== null
            ? parseCachedJobs(currentCache)
            : parseCachedJobs(localStorage.getItem(LEGACY_DASHBOARD_CACHE_KEY));
        return cachedJobs.filter((job) => isCurrentYearDate(job.saleDate));
    } catch (error) {
        console.error('Unable to read cached Dashboard jobs:', error);
        return [];
    }
};

const toDateInputValue = (date) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const getTodayDate = () => toDateInputValue(new Date());

const getYesterdayDate = () => {
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yearStart = new Date(today.getFullYear(), 0, 1);
    return toDateInputValue(yesterday < yearStart ? yearStart : yesterday);
};

const isCurrentYearDate = (date) => String(date || '').startsWith(`${new Date().getFullYear()}-`);

const normalizeFieldName = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const formatCustomerName = (value) => {
    const name = String(value || '').trim();
    if (!name || name.includes(',')) return name;

    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length < 2) return name;

    const lastName = parts.pop();
    return `${lastName}, ${parts.join(' ')}`;
};

const getCustomerSortName = (value) => {
    const name = String(value || '').trim();
    const commaIndex = name.indexOf(',');
    return commaIndex < 0
        ? name.split(/\s+/).pop() || ''
        : name.slice(0, commaIndex).trim();
};

const getTextValue = (value) => {
    if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
    if (Array.isArray(value)) {
        return value.map(getTextValue).find(Boolean) || '';
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const candidate = value.Name || value.Value || value.value || value.name
            || value.Status || value.StatusName || value.Label || value.label;
        if (candidate !== null && candidate !== undefined) return String(candidate).trim();
    }
    return '';
};

const getPipelineItemId = (item, index = 0) => {
    const pipelineItemId = getTextValue(item.PipelineItemId);
    if (pipelineItemId) return pipelineItemId;
    const parts = [
        item.ContactId || item.contactId || '',
        item['Sale Date'] || '',
        item['Appointment Date'] || '',
    ];
    return parts.some(Boolean) ? parts.join('-') : `pipeline-item-${index}`;
};

const getFieldText = (item, fieldNames) => {
    for (const fieldName of fieldNames) {
        const value = getTextValue(item?.[fieldName]);
        if (value) return value;
    }

    const normalizedNames = new Set(fieldNames.map(normalizeFieldName));
    for (const [fieldName, value] of Object.entries(item || {})) {
        if (normalizedNames.has(normalizeFieldName(fieldName))) {
            const text = getTextValue(value);
            if (text) return text;
        }
    }

    return '';
};

const getPaymentNotesText = (item) => {
    const paymentNotesField = Object.entries(item || {}).find(([fieldName]) => (
        normalizeFieldName(fieldName) === 'paymentnotes'
    ));
    if (!paymentNotesField) return '';

    const collectNotes = (value) => {
        if (Array.isArray(value)) {
            return value.map(collectNotes).filter(Boolean).join('\n');
        }
        if (value && typeof value === 'object') {
            const candidate = value.Value ?? value.value ?? value.Name ?? value.name;
            return candidate === undefined ? '' : collectNotes(candidate);
        }
        return getTextValue(value);
    };

    return collectNotes(paymentNotesField[1]);
};

const getStatusName = (item) => {
    const knownStatus = getFieldText(item, ['StatusMetaData', 'Status', 'Status Name', 'Pipeline Status']);
    if (knownStatus) return knownStatus;

    for (const [fieldName, value] of Object.entries(item || {})) {
        const normalizedName = normalizeFieldName(fieldName);
        if (!normalizedName.includes('status') || normalizedName === 'jobstatus') continue;
        const status = getTextValue(value);
        if (status) return status;
    }

    return '';
};

const getCustomerName = (item) => {
    const directName = getFieldText(item, ['contactName']);
    if (directName) return directName;

    const contactMetadata = Array.isArray(item?.ContactMetaData)
        ? item.ContactMetaData[0]
        : item?.ContactMetaData;
    return getFieldText({ ContactMetaData: contactMetadata }, ['ContactMetaData'])
        || getFieldText(item?.Contact || {}, ['Name'])
        || '';
};

const CENTRAL_CA_COUNTIES = new Set([
    'monterey',
    'sanbenito',
    'sanluisobispo',
    'santabarbara',
    'ventura',
]);
const SOUTHERN_CA_COUNTIES = new Set([
    'imperial',
    'inyo',
    'kern',
    'kings',
    'losangeles',
    'orange',
    'riverside',
    'sanbernardino',
    'sandiego',
    'tulare',
]);

const getAddressRegion = (item) => {
    const cityStateZip = getFieldText(item, [
        'City, State & Zip',
        'City, State, & Zip',
        'City, State, Zip',
    ]);
    const address = getFieldText(item, ['Address']);
    const postalCode = cityStateZip.match(/\b(\d{5})(?:-\d{4})?\b/)?.[1]
        || address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];

    const county = postalCode ? CA_ZIP_COUNTIES.get(postalCode) : '';
    if (county) {
        const normalizedCounty = normalizeFieldName(county);
        if (CENTRAL_CA_COUNTIES.has(normalizedCounty)) return 'CC';
        if (SOUTHERN_CA_COUNTIES.has(normalizedCounty)) return 'SC';
        return 'NC';
    }

    const addressStateLine = address.match(/(?:^|\r?\n)([^\r\n]*),\s*CA\b/im)?.[1];
    const addressCity = addressStateLine?.split(',').map((part) => part.trim()).pop();
    const cityCandidates = [
        cityStateZip.split(',')[0],
        addressCity,
    ];
    if (cityCandidates.some((city) => CA_CENTRAL_CITIES.has(normalizeFieldName(city)))) {
        return 'CC';
    }

    return '';
};

const getRegion = (item, salesperson) => {
    const addressRegion = getAddressRegion(item);
    if (addressRegion) return addressRegion;

    const crmRegion = getFieldText(item, ['Region']);
    if (crmRegion) {
        const normalizedRegion = normalizeFieldName(crmRegion);
        if (normalizedRegion.startsWith('az') || normalizedRegion.includes('arizona')) return 'AZ';
        if (['sc', 'cc', 'nc'].includes(normalizedRegion)) return normalizedRegion.toUpperCase();
        if (normalizedRegion.includes('south') && normalizedRegion.includes('california')) return 'SC';
        if (normalizedRegion.includes('central') && normalizedRegion.includes('california')) return 'CC';
        if (normalizedRegion.includes('north') && normalizedRegion.includes('california')) return 'NC';
    }

    const normalizedRep = salesperson.toLowerCase().replace(/[^a-z0-9]/g, '');
    const match = SALESMEN.list.find((rep) => {
        const name = String(rep.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const value = String(rep.value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return (name && normalizedRep.includes(name)) || (value && normalizedRep.includes(value));
    });

    if (match?.region === 'AZ') return 'AZ';
    if (match?.subregion) return match.subregion;

    if (normalizedRep.includes('dom') || normalizedRep.includes('sal') || normalizedRep.includes('zac')) return 'SC';
    if (normalizedRep.includes('dave') || normalizedRep.includes('nickb') || normalizedRep.includes('bennett')) return 'NC';
    if (normalizedRep.includes('chris') || normalizedRep.includes('nickm') || normalizedRep.includes('mackenzie')) return 'AZ';
    return 'CC';
};

const normalizeDate = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';

    const datePart = raw.split(/[T ]/)[0];
    const isoMatch = datePart.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (isoMatch) return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;

    const usMatch = datePart.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (usMatch) {
        const year = usMatch[3].length === 2 ? `20${usMatch[3]}` : usMatch[3];
        return `${year}-${usMatch[1].padStart(2, '0')}-${usMatch[2].padStart(2, '0')}`;
    }

    const parsedDate = new Date(raw);
    if (Number.isNaN(parsedDate.getTime())) return '';
    const year = parsedDate.getFullYear();
    const month = String(parsedDate.getMonth() + 1).padStart(2, '0');
    const day = String(parsedDate.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

const formatDate = (value) => {
    if (!value) return '';
    const [year, month, day] = value.split('-');
    return `${Number(month)}/${Number(day)}/${year}`;
};

const formatCurrency = (value) => {
    if (!String(value || '').trim()) return '';
    const numericValue = Number(String(value || '').replace(/[^0-9.-]/g, ''));
    if (!Number.isFinite(numericValue)) return String(value || '');
    return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 2,
    }).format(numericValue);
};

const getPaymentNotesTotal = (paymentNotes) => {
    let totalCents = 0;
    let amountCount = 0;

    const amountPattern = /(\()?(-)?\$\s*(-)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(\))?/g;
    for (const [, openParenthesis, prefixSign, amountSign, amountText, closeParenthesis] of String(paymentNotes || '').matchAll(amountPattern)) {
        const normalizedAmount = amountText.replace(/,/g, '');
        const amount = Number(normalizedAmount);
        if (!Number.isFinite(amount)) continue;

        const isNegative = prefixSign || amountSign || (openParenthesis && closeParenthesis);
        totalCents += (isNegative ? -1 : 1) * Math.round(amount * 100);
        amountCount += 1;
    }

    return amountCount > 0 ? totalCents / 100 : null;
};

const getBalanceDue = (job) => {
    const rawSaleAmount = String(job.amount ?? '').replace(/[^0-9.-]/g, '');
    if (!rawSaleAmount) return null;

    const saleAmount = Number(rawSaleAmount);
    if (!Number.isFinite(saleAmount)) return null;

    const paymentTotal = getPaymentNotesTotal(job.paymentNotes) ?? 0;
    const saleAmountCents = Math.round(saleAmount * 100);
    const balanceDueCents = saleAmountCents - Math.round(paymentTotal * 100);
    const mainStatus = normalizeFieldName(job.mainStatus);
    const isCancelled = mainStatus.includes('cancelled') || mainStatus.includes('canceled');

    return (balanceDueCents - (isCancelled ? saleAmountCents : 0)) / 100;
};

const getSaleAmount = (item) => {
    const amount = getFieldText(item, ['Sale Amount', 'Approved Amount', 'Contract Amount']);
    if (amount) return amount;

    for (const [fieldName, value] of Object.entries(item || {})) {
        const normalizedName = normalizeFieldName(fieldName);
        const isAmountField = (normalizedName.includes('sale') || normalizedName.includes('approved') || normalizedName.includes('contract'))
            && normalizedName.includes('amount');
        const text = getTextValue(value);
        if (isAmountField && text) return text;
    }

    return '';
};

const mapSoldJob = (item, index) => {
    const salesperson = getFieldText(item, ['Sales Rep Assigned', 'Salesman', 'Sales Rep']);
    const mainStatus = getStatusName(item);
    return {
        id: getPipelineItemId(item, index),
        pipelineItemId: getTextValue(item.PipelineItemId),
        contactId: getTextValue(item.ContactId || item.contactId),
        region: getRegion(item, salesperson),
        saleDate: normalizeDate(getFieldText(item, ['Sale Date'])),
        salesperson,
        customer: getCustomerName(item),
        amount: formatCurrency(getSaleAmount(item)),
        mainStatus,
        status: normalizeFieldName(mainStatus).includes('cancel')
            ? 'Cancelled'
            : getFieldText(item, ['JOB STATUS', 'Job Status']) || mainStatus,
        installDate: normalizeDate(getFieldText(item, ['Est. Installation Start Date'])),
        completionDate: normalizeDate(getFieldText(item, ['Actual Installation Completion Date? (Production)'])),
        paymentDate: normalizeDate(getFieldText(item, ['Est. Payment/Collection Date'])),
        accountingPaymentDate: normalizeDate(getFieldText(item, ['Pay Date? - (Accounting)'])),
        paymentType: getFieldText(item, ['Payment Type']),
        paymentNotes: getPaymentNotesText(item),
    };
};

const isIncludedJob = (item) => {
    const status = normalizeFieldName(getStatusName(item));
    return INCLUDED_MAIN_STATUSES.some((includedStatus) => status.includes(includedStatus));
};

const isIncludedJobRow = (job) => {
    const status = normalizeFieldName(job.mainStatus);
    return INCLUDED_MAIN_STATUSES.some((includedStatus) => status.includes(includedStatus));
};

const JOB_REFRESH_FIELDS = [
    'region',
    'saleDate',
    'salesperson',
    'customer',
    'amount',
    'mainStatus',
    'status',
    'installDate',
    'completionDate',
    'paymentDate',
    'accountingPaymentDate',
    'paymentType',
    'paymentNotes',
];
const JOB_FIELDS_ALLOWING_EMPTY_REFRESH = new Set([
    'completionDate',
    'paymentDate',
    'accountingPaymentDate',
]);

const mergeRefreshedJob = (previousJob, updatedJob) => ({
    ...previousJob,
    ...Object.fromEntries(
        JOB_REFRESH_FIELDS.map((key) => [
            key,
            JOB_FIELDS_ALLOWING_EMPTY_REFRESH.has(key)
                ? updatedJob[key]
                : updatedJob[key] || previousJob[key],
        ]),
    ),
});

const getJobRowStyle = (job) => {
    return {
        '--region-hue': REGION_HUES[job.region] ?? REGION_HUES.CC,
        '--region-saturation': REGION_SATURATION,
    };
};

const getPaymentStatusClass = (job) => {
    const mainStatus = normalizeFieldName(job.mainStatus);
    if (mainStatus.includes('cancelled') || mainStatus.includes('canceled')) return 'statusCancelled';

    const status = normalizeFieldName(job.status);
    if (status.includes('donenotpaid') || status.includes('finalinspectionpending')) return 'statusDoneNotPaid';
    if (status.includes('donepaid')) return 'statusDonePaid';
    if (status.includes('notstarted') || status.includes('onhold')) return 'statusNotStarted';
    if (status.includes('scheduled') || status.includes('inprogress') || status.includes('outforpermits') || status.includes('inmaterials')) return 'statusScheduled';
    return '';
};

export default function Dashboard() {
    const [jobs, setJobs] = useState(readCachedJobs);
    const [pipelineItemCount, setPipelineItemCount] = useState(jobs.length || null);
    const [savedPreferences] = useState(readDashboardPreferences);
    const [mainStatusValues, setMainStatusValues] = useState([]);
    const [search, setSearch] = useState(savedPreferences.search || '');
    const [columnFilters, setColumnFilters] = useState(savedPreferences.columnFilters || {});
    const [paymentNotesPresence, setPaymentNotesPresence] = useState(savedPreferences.paymentNotesPresence || 'all');
    const [paymentNotesContains, setPaymentNotesContains] = useState(savedPreferences.paymentNotesContains || '');
    const [saleDateRange, setSaleDateRange] = useState(savedPreferences.saleDateRange || { start: '', end: '' });
    const [installDateRange, setInstallDateRange] = useState(savedPreferences.installDateRange || { start: '', end: '' });
    const [installDatePresence, setInstallDatePresence] = useState(savedPreferences.installDatePresence || 'all');
    const [completionDateRange, setCompletionDateRange] = useState(savedPreferences.completionDateRange || { start: '', end: '' });
    const [completionDatePresence, setCompletionDatePresence] = useState(savedPreferences.completionDatePresence || 'all');
    const [paymentDateRange, setPaymentDateRange] = useState(savedPreferences.paymentDateRange || { start: '', end: '' });
    const [paymentDatePresence, setPaymentDatePresence] = useState(savedPreferences.paymentDatePresence || 'all');
    const [accountingPaymentDateRange, setAccountingPaymentDateRange] = useState(
        savedPreferences.accountingPaymentDateRange || { start: '', end: '' },
    );
    const [accountingPaymentDatePresence, setAccountingPaymentDatePresence] = useState(
        savedPreferences.accountingPaymentDatePresence || 'all',
    );
    const [amountRange, setAmountRange] = useState(savedPreferences.amountRange || { min: '', max: '' });
    const [balanceDueRange, setBalanceDueRange] = useState(savedPreferences.balanceDueRange || { min: '', max: '' });
    const [sort, setSort] = useState({ column: 'saleDate', direction: 'desc' });
    const [visibleColumnKeys, setVisibleColumnKeys] = useState(
        () => new Set(savedPreferences.visibleColumnKeys || DEFAULT_VISIBLE_COLUMN_KEYS),
    );
    const [filterLogic, setFilterLogic] = useState(savedPreferences.filterLogic || 'and');
    const [selectedJobIds, setSelectedJobIds] = useState(() => new Set(savedPreferences.selectedJobIds || []));
    const [selectionFilter, setSelectionFilter] = useState(savedPreferences.selectionFilter || 'all');
    const [reloadFromDate, setReloadFromDate] = useState(getYesterdayDate);
    const [loading, setLoading] = useState(false);
    const [loadCancelled, setLoadCancelled] = useState(false);
    const [error, setError] = useState('');
    const activeLoadController = useRef(null);
    const selectAllCheckboxRef = useRef(null);
    const cachedJobsRef = useRef(jobs);

    useEffect(() => {
        try {
            localStorage.setItem(DASHBOARD_PREFERENCES_KEY, JSON.stringify({
                visibleColumnKeys: Array.from(visibleColumnKeys),
                search,
                columnFilters,
                paymentNotesPresence,
                paymentNotesContains,
                saleDateRange,
                installDateRange,
                installDatePresence,
                completionDateRange,
                completionDatePresence,
                paymentDateRange,
                paymentDatePresence,
                accountingPaymentDateRange,
                accountingPaymentDatePresence,
                amountRange,
                balanceDueRange,
                filterLogic,
                selectionFilter,
                selectedJobIds: Array.from(selectedJobIds),
            }));
        } catch (storageError) {
            console.error('Unable to save Dashboard preferences:', storageError);
        }
    }, [
        visibleColumnKeys,
        search,
        columnFilters,
        paymentNotesPresence,
        paymentNotesContains,
        saleDateRange,
        installDateRange,
        installDatePresence,
        completionDateRange,
        completionDatePresence,
        paymentDateRange,
        paymentDatePresence,
        accountingPaymentDateRange,
        accountingPaymentDatePresence,
        amountRange,
        balanceDueRange,
        filterLogic,
        selectionFilter,
        selectedJobIds,
    ]);

    const storeJobs = useCallback((nextJobs) => {
        cachedJobsRef.current = nextJobs;
        setJobs(nextJobs);
        try {
            localStorage.setItem(DASHBOARD_CACHE_KEY, JSON.stringify(nextJobs));
        } catch (storageError) {
            console.error('Unable to save cached Dashboard jobs:', storageError);
            setError('Jobs loaded, but the Dashboard could not save its local cache.');
        }
    }, []);

    const loadJobs = useCallback(async (mode = 'refresh', options = {}) => {
        const cachedJobs = cachedJobsRef.current;
        const selectedIds = options.selectedIds || new Set();

        const controller = new AbortController();
        activeLoadController.current = controller;
        setLoading(true);
        setLoadCancelled(false);
        setError('');

        try {
            if (mode === 'incremental') {
                const currentYearStartDate = `${new Date().getFullYear()}-01-01`;
                const todayDate = getTodayDate();
                const [startYear, startMonth, startDay] = (options.startDate || '').split('-').map(Number);
                const parsedStartDate = new Date(startYear, startMonth - 1, startDay);
                if (
                    !/^\d{4}-\d{2}-\d{2}$/.test(options.startDate || '')
                    || Number.isNaN(parsedStartDate.getTime())
                    || toDateInputValue(parsedStartDate) !== options.startDate
                    || options.startDate < currentYearStartDate
                    || options.startDate > todayDate
                ) {
                    throw new Error('Choose a reload start date within the current year and not later than today.');
                }

                const tomorrow = new Date();
                tomorrow.setDate(tomorrow.getDate() + 1);
                const contactRequestErrors = [];
                const contactItemsCache = new Map();
                const eventItemsPromise = (async () => {
                    const eventItems = [];
                    const endDate = toDateInputValue(tomorrow);
                    let cursor = new Date(startYear, startMonth - 1, startDay);

                    while (toDateInputValue(cursor) < endDate) {
                        const nextMonth = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
                        const chunkEnd = nextMonth < tomorrow ? nextMonth : tomorrow;
                        eventItems.push(...await getEventPipelinesForDate(
                            PIPELINE_ID,
                            toDateInputValue(cursor),
                            toDateInputValue(chunkEnd),
                            {
                                signal: controller.signal,
                                contactItemsCache,
                                onContactError: (contactId, contactError) => {
                                    contactRequestErrors.push({ contactId, message: contactError.message });
                                },
                            },
                        ));
                        cursor = chunkEnd;
                    }

                    return eventItems;
                })();
                const [directItemsResponse, eventItems] = await Promise.all([
                    makeRequest(
                        'GetPipelineItems',
                        { PipelineId: PIPELINE_ID },
                        { signal: controller.signal },
                    ),
                    eventItemsPromise,
                ]);
                if (!Array.isArray(directItemsResponse.Results)) {
                    throw new Error('CRM response did not include a pipeline item list.');
                }

                const itemsById = new Map();
                [...directItemsResponse.Results, ...eventItems].forEach((item, index) => {
                    const id = getPipelineItemId(item, index);
                    itemsById.set(id, { ...itemsById.get(id), ...item });
                });
                const refreshedJobsById = new Map(
                    Array.from(itemsById.values())
                        .filter((item) => isIncludedJob(item)
                            && isCurrentYearDate(normalizeDate(getFieldText(item, ['Sale Date']))))
                        .map((item, index) => {
                            const job = mapSoldJob(item, index);
                            return [job.pipelineItemId || job.id, job];
                        }),
                );
                const isFullYearReload = options.startDate === currentYearStartDate;
                const knownJobIds = new Set(cachedJobs.map((job) => job.pipelineItemId || job.id));
                const refreshedJobs = isFullYearReload
                    ? Array.from(refreshedJobsById.values())
                    : cachedJobs.map((job) => {
                        const jobId = job.pipelineItemId || job.id;
                        const updatedJob = refreshedJobsById.get(jobId);
                        return updatedJob ? mergeRefreshedJob(job, updatedJob) : job;
                    });
                if (!isFullYearReload) {
                    refreshedJobsById.forEach((job, jobId) => {
                        if (!knownJobIds.has(jobId)) {
                            refreshedJobs.push(job);
                        }
                    });
                }

                const currentYearJobs = refreshedJobs
                    .filter(isIncludedJobRow)
                    .filter((job) => isCurrentYearDate(job.saleDate))
                    .sort((a, b) => b.saleDate.localeCompare(a.saleDate));
                if (isFullYearReload) {
                    const currentJobIds = new Set(currentYearJobs.map((job) => job.id));
                    setSelectedJobIds((current) => new Set(
                        Array.from(current).filter((jobId) => currentJobIds.has(jobId)),
                    ));
                }
                setPipelineItemCount(itemsById.size);
                setMainStatusValues(Array.from(new Set(
                    Array.from(itemsById.values()).map(getStatusName).filter(Boolean),
                )).sort());
                storeJobs(currentYearJobs);
                if (contactRequestErrors.length > 0) {
                    const firstError = contactRequestErrors[0];
                    setError(
                        `${contactRequestErrors.length} CRM contact lookup(s) failed; results may be incomplete. `
                        + `First failure: ${firstError.contactId}: ${firstError.message}`,
                    );
                }
                return;
            }

            if (mode === 'refresh') {
                const jobsByContact = new Map();
                const unrefreshableJobs = [];

                cachedJobs
                    .filter((job) => selectedIds.has(job.id))
                    .forEach((job) => {
                        if (!job.pipelineItemId || !job.contactId) {
                            unrefreshableJobs.push(job);
                            return;
                        }

                        const contactJobs = jobsByContact.get(job.contactId) || new Set();
                        contactJobs.add(job.pipelineItemId);
                        jobsByContact.set(job.contactId, contactJobs);
                    });

                const directItemsPromise = makeRequest(
                    'GetPipelineItems',
                    { PipelineId: PIPELINE_ID },
                    { signal: controller.signal },
                );
                const [contactResults, directItemsResponse] = await Promise.all([
                    Promise.all(
                        Array.from(jobsByContact, async ([contactId, targetIds]) => {
                            const items = await getPipelineItemsAttachedToContact(
                                PIPELINE_ID,
                                contactId,
                                { signal: controller.signal },
                            );
                            return { contactId, targetIds, items };
                        }),
                    ),
                    directItemsPromise,
                ]);
                if (!Array.isArray(directItemsResponse.Results)) {
                    throw new Error('CRM response did not include a pipeline item list.');
                }

                const updatedJobsById = new Map();

                contactResults.forEach(({ contactId, targetIds, items }) => {
                    items.forEach((item, index) => {
                        const pipelineItemId = getTextValue(item.PipelineItemId);
                        if (!targetIds.has(pipelineItemId)) return;

                        const previousJob = cachedJobs.find((job) => job.pipelineItemId === pipelineItemId);
                        if (!previousJob) return;

                        const updatedJob = mapSoldJob({
                            ...item,
                            ContactId: item.ContactId || contactId,
                            contactId,
                        }, index);
                        updatedJobsById.set(pipelineItemId, mergeRefreshedJob(previousJob, updatedJob));
                    });
                });

                const selectedPipelineItemIds = new Set(
                    Array.from(jobsByContact.values()).flatMap((targetIds) => Array.from(targetIds)),
                );
                directItemsResponse.Results.forEach((item, index) => {
                    const pipelineItemId = getTextValue(item.PipelineItemId);
                    if (!selectedPipelineItemIds.has(pipelineItemId) || updatedJobsById.has(pipelineItemId)) return;

                    const previousJob = cachedJobs.find((job) => job.pipelineItemId === pipelineItemId);
                    if (!previousJob) return;

                    const updatedJob = mapSoldJob({
                        ...item,
                        ContactId: item.ContactId || previousJob.contactId,
                        contactId: item.contactId || item.ContactId || previousJob.contactId,
                    }, index);
                    updatedJobsById.set(pipelineItemId, mergeRefreshedJob(previousJob, updatedJob));
                });

                const knownJobIds = new Set(cachedJobs.map((job) => job.pipelineItemId || job.id));
                const newJobs = directItemsResponse.Results
                    .filter(isIncludedJob)
                    .map((item, index) => mapSoldJob(item, index))
                    .filter((job) => isCurrentYearDate(job.saleDate))
                    .filter((job) => {
                        const jobId = job.pipelineItemId || job.id;
                        if (knownJobIds.has(jobId)) return false;
                        knownJobIds.add(jobId);
                        return true;
                    });
                const refreshedJobs = [
                    ...cachedJobs.map((job) => updatedJobsById.get(job.pipelineItemId) || job),
                    ...newJobs,
                ]
                    .filter(isIncludedJobRow)
                    .sort((a, b) => b.saleDate.localeCompare(a.saleDate));
                setPipelineItemCount(refreshedJobs.length);
                setMainStatusValues(Array.from(new Set(refreshedJobs.map((job) => job.mainStatus).filter(Boolean))).sort());
                storeJobs(refreshedJobs);
                if (unrefreshableJobs.length > 0) {
                    setError(`${unrefreshableJobs.length} selected job(s) could not be refreshed because a PipelineItemId or ContactId is missing.`);
                }
                return;
            }

        } catch (loadError) {
            if (controller.signal.aborted) {
                setLoadCancelled(true);
            } else {
                controller.abort();
                setError(loadError.message || 'Failed to load sold jobs.');
            }
        } finally {
            if (activeLoadController.current === controller) {
                activeLoadController.current = null;
                setLoading(false);
            }
        }
    }, [storeJobs]);

    const filteredJobs = useMemo(() => {
        const query = search.trim().toLowerCase();
        const paymentNotesQuery = paymentNotesContains.trim().toLowerCase();
        const filtered = jobs.filter((job) => {
            if (!isCurrentYearDate(job.saleDate)) return false;

            const filterResults = [];
            const addFilterResult = (active, matches) => {
                if (active) filterResults.push(matches);
            };
            const paymentNotes = String(job.paymentNotes || '');
            const hasPaymentNotes = Boolean(paymentNotes.trim());
            addFilterResult(
                selectionFilter === 'selected',
                selectedJobIds.has(job.id),
            );
            addFilterResult(
                paymentNotesPresence !== 'all',
                paymentNotesPresence === 'has' ? hasPaymentNotes : !hasPaymentNotes,
            );
            addFilterResult(
                Boolean(paymentNotesQuery),
                paymentNotes.toLowerCase().includes(paymentNotesQuery),
            );
            addFilterResult(
                Boolean(saleDateRange.start || saleDateRange.end),
                (!saleDateRange.start || job.saleDate >= saleDateRange.start)
                    && (!saleDateRange.end || job.saleDate <= saleDateRange.end),
            );

            const installDate = String(job.installDate || '').trim();
            addFilterResult(
                installDatePresence !== 'all' || Boolean(installDateRange.start || installDateRange.end),
                (installDatePresence === 'all'
                    || (installDatePresence === 'has' ? Boolean(installDate) : !installDate))
                    && (!installDateRange.start || (installDate && installDate >= installDateRange.start))
                    && (!installDateRange.end || (installDate && installDate <= installDateRange.end)),
            );

            const completionDate = String(job.completionDate || '').trim();
            addFilterResult(
                completionDatePresence !== 'all' || Boolean(completionDateRange.start || completionDateRange.end),
                (completionDatePresence === 'all'
                    || (completionDatePresence === 'has' ? Boolean(completionDate) : !completionDate))
                    && (!completionDateRange.start || (completionDate && completionDate >= completionDateRange.start))
                    && (!completionDateRange.end || (completionDate && completionDate <= completionDateRange.end)),
            );

            const paymentDate = String(job.paymentDate || '').trim();
            addFilterResult(
                paymentDatePresence !== 'all' || Boolean(paymentDateRange.start || paymentDateRange.end),
                (paymentDatePresence === 'all'
                    || (paymentDatePresence === 'has' ? Boolean(paymentDate) : !paymentDate))
                    && (!paymentDateRange.start || (paymentDate && paymentDate >= paymentDateRange.start))
                    && (!paymentDateRange.end || (paymentDate && paymentDate <= paymentDateRange.end)),
            );

            const accountingPaymentDate = String(job.accountingPaymentDate || '').trim();
            addFilterResult(
                accountingPaymentDatePresence !== 'all'
                    || Boolean(accountingPaymentDateRange.start || accountingPaymentDateRange.end),
                (accountingPaymentDatePresence === 'all'
                    || (accountingPaymentDatePresence === 'has'
                        ? Boolean(accountingPaymentDate)
                        : !accountingPaymentDate))
                    && (!accountingPaymentDateRange.start
                        || (accountingPaymentDate && accountingPaymentDate >= accountingPaymentDateRange.start))
                    && (!accountingPaymentDateRange.end
                        || (accountingPaymentDate && accountingPaymentDate <= accountingPaymentDateRange.end)),
            );

            const hasAmountRange = amountRange.min !== '' || amountRange.max !== '';
            if (hasAmountRange) {
                const rawAmount = String(job.amount || '').replace(/[^0-9.-]/g, '');
                const amount = Number(rawAmount);
                addFilterResult(
                    true,
                    Boolean(rawAmount)
                        && Number.isFinite(amount)
                        && (amountRange.min === '' || amount >= Number(amountRange.min))
                        && (amountRange.max === '' || amount <= Number(amountRange.max)),
                );
            }

            const hasBalanceDueRange = balanceDueRange.min !== '' || balanceDueRange.max !== '';
            if (hasBalanceDueRange) {
                const balanceDue = getBalanceDue(job);
                addFilterResult(
                    true,
                    balanceDue !== null
                        && (balanceDueRange.min === '' || balanceDue >= Number(balanceDueRange.min))
                        && (balanceDueRange.max === '' || balanceDue <= Number(balanceDueRange.max)),
                );
            }

            COLUMNS.forEach((column) => {
                if (
                    NO_COLUMN_FILTER_KEYS.has(column.key)
                    || column.key === 'saleDate'
                    || column.key === 'amount'
                ) return;

                const selectedValue = columnFilters[column.key];
                const value = String(job[column.key] || '');
                if (MULTI_SELECT_FILTER_KEYS.has(column.key)) {
                    addFilterResult(
                        Array.isArray(selectedValue),
                        !Array.isArray(selectedValue) || selectedValue.includes(value || EMPTY_VALUE),
                    );
                    return;
                }

                const active = Boolean(selectedValue && selectedValue !== ALL_VALUES);
                addFilterResult(
                    active,
                    selectedValue === EMPTY_VALUE ? !value : value === selectedValue,
                );
            });

            addFilterResult(
                Boolean(query),
                Object.values(job).some((value) => String(value).toLowerCase().includes(query))
                    || String(getBalanceDue(job) ?? '').includes(query)
                    || formatCustomerName(job.customer).toLowerCase().includes(query),
            );

            return filterLogic === 'or'
                ? filterResults.length === 0 || filterResults.some(Boolean)
                : filterResults.every(Boolean);
        });

        return filtered.sort((a, b) => {
            const aValue = sort.column === 'balanceDue' ? getBalanceDue(a) : a[sort.column] || '';
            const bValue = sort.column === 'balanceDue' ? getBalanceDue(b) : b[sort.column] || '';
            const comparison = sort.column === 'amount' || sort.column === 'balanceDue'
                ? Number(String(aValue).replace(/[^0-9.-]/g, '')) - Number(String(bValue).replace(/[^0-9.-]/g, ''))
                : sort.column === 'customer'
                    ? getCustomerSortName(aValue).localeCompare(getCustomerSortName(bValue), undefined, { numeric: true, sensitivity: 'base' })
                : String(aValue).localeCompare(String(bValue), undefined, { numeric: true, sensitivity: 'base' });
            return sort.direction === 'asc' ? comparison : -comparison;
        });
    }, [
        jobs,
        search,
        filterLogic,
        columnFilters,
        paymentNotesPresence,
        paymentNotesContains,
        saleDateRange,
        installDateRange,
        installDatePresence,
        completionDateRange,
        completionDatePresence,
        paymentDateRange,
        paymentDatePresence,
        accountingPaymentDateRange,
        accountingPaymentDatePresence,
        amountRange,
        balanceDueRange,
        sort,
        selectedJobIds,
        selectionFilter,
    ]);

    const visibleColumns = COLUMNS.filter((column) => visibleColumnKeys.has(column.key));
    const allColumnsVisible = visibleColumns.length === COLUMNS.length;
    const allVisibleJobsSelected = filteredJobs.length > 0
        && filteredJobs.every((job) => selectedJobIds.has(job.id));
    const someVisibleJobsSelected = filteredJobs.some((job) => selectedJobIds.has(job.id));

    useEffect(() => {
        if (selectAllCheckboxRef.current) {
            selectAllCheckboxRef.current.indeterminate = someVisibleJobsSelected && !allVisibleJobsSelected;
        }
    }, [allVisibleJobsSelected, someVisibleJobsSelected]);

    const toggleSort = (column) => {
        setSort((current) => ({
            column,
            direction: current.column === column && current.direction === 'asc' ? 'desc' : 'asc',
        }));
    };

    const toggleColumn = (columnKey) => {
        setVisibleColumnKeys((current) => {
            const next = new Set(current);
            if (next.has(columnKey)) {
                next.delete(columnKey);
            } else {
                next.add(columnKey);
            }
            return next;
        });
    };

    const clearFilters = () => {
        setSearch('');
        setColumnFilters({});
        setPaymentNotesPresence('all');
        setPaymentNotesContains('');
        setFilterLogic('and');
        setSaleDateRange({ start: '', end: '' });
        setInstallDateRange({ start: '', end: '' });
        setInstallDatePresence('all');
        setCompletionDateRange({ start: '', end: '' });
        setCompletionDatePresence('all');
        setPaymentDateRange({ start: '', end: '' });
        setPaymentDatePresence('all');
        setAccountingPaymentDateRange({ start: '', end: '' });
        setAccountingPaymentDatePresence('all');
        setAmountRange({ min: '', max: '' });
        setBalanceDueRange({ min: '', max: '' });
    };

    const cancelLoading = () => {
        activeLoadController.current?.abort();
    };
    const hasLoadedData = jobs.length > 0 || pipelineItemCount !== null;
    return (
        <section className={styles.container} aria-labelledby="dashboard-title">
            <header className={styles.header}>
                <div>
                    <h2 id="dashboard-title">Dashboard</h2>
                    <p>{filteredJobs.length} of {jobs.length} jobs</p>
                </div>
                <div className={styles.controls}>
                    <div className={styles.columnGroup}>
                        <span className={styles.controlGroupLabel}>Columns</span>
                        <div className={styles.columnVisibility}>
                            <button
                                className={`${styles.clearButton} ${styles.columnVisibilityTrigger}`}
                                type="button"
                                popovertarget="dashboard-column-visibility"
                                style={{ anchorName: '--dashboard-column-visibility' }}
                                aria-label="Select visible columns"
                            >
                                Select columns
                            </button>
                            <div
                                id="dashboard-column-visibility"
                                className={`${styles.multiSelectOptions} ${styles.columnVisibilityOptions}`}
                                popover="auto"
                                style={{ positionAnchor: '--dashboard-column-visibility' }}
                            >
                                <label>
                                    <input
                                        type="checkbox"
                                        checked={allColumnsVisible}
                                        onChange={(event) => setVisibleColumnKeys(
                                            event.target.checked
                                                ? new Set(COLUMNS.map((column) => column.key))
                                                : new Set(),
                                        )}
                                    />
                                    Show all columns
                                </label>
                                {COLUMNS.map((column) => (
                                    <label key={column.key}>
                                        <input
                                            type="checkbox"
                                            checked={visibleColumnKeys.has(column.key)}
                                            onChange={() => toggleColumn(column.key)}
                                        />
                                        {column.label}
                                    </label>
                                ))}
                            </div>
                        </div>
                    </div>
                    <div className={styles.filterControls}>
                        <span className={styles.controlGroupLabel}>Filters</span>
                        <div className={styles.filterOptions}>
                            <div className={styles.searchField}>
                                <input
                                    className={styles.searchInput}
                                    type="text"
                                    value={search}
                                    onChange={(event) => setSearch(event.target.value)}
                                    placeholder="Search"
                                    aria-label="Search"
                                />
                                {search && (
                                    <button
                                        className={styles.clearSearch}
                                        type="button"
                                        onClick={() => setSearch('')}
                                        aria-label="Clear filter"
                                        title="Clear filter"
                                    >
                                        ×
                                    </button>
                                )}
                            </div>
                            <label className={styles.filterLogicControl}>
                                <span>Filter logic:</span>
                                <select
                                    value={filterLogic}
                                    onChange={(event) => setFilterLogic(event.target.value)}
                                    aria-label="Filter logic"
                                >
                                    <option value="and">Match all</option>
                                    <option value="or">Match any</option>
                                </select>
                            </label>
                            <button className={styles.clearButton} type="button" onClick={clearFilters} disabled={loading}>
                                Reset filters
                            </button>
                        </div>
                    </div>
                    <div className={styles.dataControls}>
                        <div className={styles.dataActionGroups}>
                            <div className={styles.dataActionGroup}>
                                <span className={styles.controlGroupLabel}>Load</span>
                                <div className={styles.dataOptions}>
                                    {loading ? (
                                        <button className={styles.cancelButton} type="button" onClick={cancelLoading}>
                                            Cancel
                                        </button>
                                    ) : (
                                        <>
                                            <label className={styles.reloadFromControl}>
                                                <input
                                                    type="date"
                                                    value={reloadFromDate}
                                                    min={`${new Date().getFullYear()}-01-01`}
                                                    max={getTodayDate()}
                                                    onChange={(event) => setReloadFromDate(event.target.value)}
                                                    aria-label="Reload pipelines since date"
                                                />
                                            </label>
                                            <button
                                                className={hasLoadedData ? styles.refreshButton : ''}
                                                type="button"
                                                disabled={!reloadFromDate}
                                                title="Load pipeline data from the selected appointment date onward; choose January 1 for the full year"
                                                onClick={() => loadJobs('incremental', { startDate: reloadFromDate })}
                                            >
                                                Load
                                            </button>
                                        </>
                                    )}
                                </div>
                            </div>
                            {!loading && (
                                <div className={styles.dataActionGroup}>
                                    <span className={styles.controlGroupLabel}>Refresh</span>
                                    <div className={styles.dataOptions}>
                                        <button
                                            className={hasLoadedData ? '' : styles.refreshButton}
                                            type="button"
                                            title="Update selected jobs from the CRM"
                                            onClick={() => loadJobs('refresh', { selectedIds: selectedJobIds })}
                                        >
                                            Refresh
                                        </button>
                                        <label className={styles.selectAllLabel}>
                                            Select all
                                            <input
                                                ref={selectAllCheckboxRef}
                                                type="checkbox"
                                                checked={allVisibleJobsSelected}
                                                disabled={filteredJobs.length === 0}
                                                onChange={(event) => setSelectedJobIds(
                                                    event.target.checked
                                                        ? new Set(filteredJobs.map((job) => job.id))
                                                        : new Set(),
                                                )}
                                            />
                                        </label>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </header>

            {error && <div className={styles.error} role="alert">Error: {error}</div>}
            {loadCancelled && <div className={styles.message}>Loading cancelled. Search or Refresh to try again.</div>}
            {loading && jobs.length === 0 && <div className={styles.message}>Loading jobs...</div>}
            {!loading && !error && jobs.length === 0 && (
                <div className={styles.message}>
                    {pipelineItemCount === 0
                        ? 'The CRM returned no pipeline items.'
                        : pipelineItemCount === null
                            ? 'Click Load to load jobs.'
                            : `Loaded ${pipelineItemCount} CRM pipeline items, but none had a main Status containing "Sale Won" or "Cancelled". Status values returned: ${mainStatusValues.join(' | ') || 'none readable'}.`}
                </div>
            )}
            {jobs.length > 0 && (
                <div className={styles.tableWrapper}>
                    <table className={styles.table}>
                        <thead>
                            <tr>
                                {visibleColumns.map((column) => {
                                    const isSorted = sort.column === column.key;
                                    const options = Array.from(new Set(jobs.map((job) => job[column.key]).filter(Boolean)))
                                        .sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }));
                                    const hasEmptyValues = jobs.some((job) => !job[column.key]);
                                    const filterOptions = hasEmptyValues ? [EMPTY_VALUE, ...options] : options;
                                    const selectedOptions = Array.isArray(columnFilters[column.key])
                                        ? columnFilters[column.key]
                                        : filterOptions;
                                    const allOptionsSelected = filterOptions.every((value) => selectedOptions.includes(value));

                                    return (
                                        <th
                                            key={column.key}
                                            className={NO_COLUMN_FILTER_KEYS.has(column.key)
                                                && column.key !== 'balanceDue'
                                                && column.key !== 'paymentNotes'
                                                ? styles.noFilterHeader
                                                : ''}
                                            scope="col"
                                            aria-sort={isSorted ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
                                        >
                                            <button
                                                className={styles.sortButton}
                                                type="button"
                                                onClick={() => toggleSort(column.key)}
                                                aria-label={`Sort by ${column.label}`}
                                            >
                                                {column.label}{isSorted ? (sort.direction === 'asc' ? ' ▲' : ' ▼') : ''}
                                            </button>
                                            {column.key === 'saleDate' ? (
                                                <div className={styles.dateRangeFilter}>
                                                    <label>
                                                        <span>From</span>
                                                        <input
                                                            type="date"
                                                            value={saleDateRange.start}
                                                            max={saleDateRange.end || undefined}
                                                            onChange={(event) => setSaleDateRange((current) => ({
                                                                ...current,
                                                                start: event.target.value,
                                                            }))}
                                                            aria-label="Date Sold start date"
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>To</span>
                                                        <input
                                                            type="date"
                                                            value={saleDateRange.end}
                                                            min={saleDateRange.start || undefined}
                                                            onChange={(event) => setSaleDateRange((current) => ({
                                                                ...current,
                                                                end: event.target.value,
                                                            }))}
                                                            aria-label="Date Sold end date"
                                                        />
                                                    </label>
                                                </div>
                                            ) : column.key === 'installDate' ? (
                                                <div className={styles.dateRangeFilter}>
                                                    <select
                                                        className={styles.datePresenceFilter}
                                                        value={installDatePresence}
                                                        onChange={(event) => setInstallDatePresence(event.target.value)}
                                                        aria-label="Filter estimated install date presence"
                                                    >
                                                        <option value="all">All dates</option>
                                                        <option value="has">Nonempty</option>
                                                        <option value="none">Empty</option>
                                                    </select>
                                                    <label>
                                                        <span>From</span>
                                                        <input
                                                            type="date"
                                                            value={installDateRange.start}
                                                            max={installDateRange.end || undefined}
                                                            onChange={(event) => setInstallDateRange((current) => ({
                                                                ...current,
                                                                start: event.target.value,
                                                            }))}
                                                            aria-label="Estimated install date start"
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>To</span>
                                                        <input
                                                            type="date"
                                                            value={installDateRange.end}
                                                            min={installDateRange.start || undefined}
                                                            onChange={(event) => setInstallDateRange((current) => ({
                                                                ...current,
                                                                end: event.target.value,
                                                            }))}
                                                            aria-label="Estimated install date end"
                                                        />
                                                    </label>
                                                </div>
                                            ) : column.key === 'completionDate' ? (
                                                <div className={styles.dateRangeFilter}>
                                                    <select
                                                        className={styles.datePresenceFilter}
                                                        value={completionDatePresence}
                                                        onChange={(event) => setCompletionDatePresence(event.target.value)}
                                                        aria-label="Filter completion date presence"
                                                    >
                                                        <option value="all">All dates</option>
                                                        <option value="has">Nonempty</option>
                                                        <option value="none">Empty</option>
                                                    </select>
                                                    <label>
                                                        <span>From</span>
                                                        <input
                                                            type="date"
                                                            value={completionDateRange.start}
                                                            max={completionDateRange.end || undefined}
                                                            onChange={(event) => setCompletionDateRange((current) => ({
                                                                ...current,
                                                                start: event.target.value,
                                                            }))}
                                                            aria-label="Completion date start"
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>To</span>
                                                        <input
                                                            type="date"
                                                            value={completionDateRange.end}
                                                            min={completionDateRange.start || undefined}
                                                            onChange={(event) => setCompletionDateRange((current) => ({
                                                                ...current,
                                                                end: event.target.value,
                                                            }))}
                                                            aria-label="Completion date end"
                                                        />
                                                    </label>
                                                </div>
                                            ) : column.key === 'paymentDate' ? (
                                                <div className={styles.dateRangeFilter}>
                                                    <select
                                                        className={styles.datePresenceFilter}
                                                        value={paymentDatePresence}
                                                        onChange={(event) => setPaymentDatePresence(event.target.value)}
                                                        aria-label="Filter estimated payment date presence"
                                                    >
                                                        <option value="all">All dates</option>
                                                        <option value="has">Nonempty</option>
                                                        <option value="none">Empty</option>
                                                    </select>
                                                    <label>
                                                        <span>From</span>
                                                        <input
                                                            type="date"
                                                            value={paymentDateRange.start}
                                                            max={paymentDateRange.end || undefined}
                                                            onChange={(event) => setPaymentDateRange((current) => ({
                                                                ...current,
                                                                start: event.target.value,
                                                            }))}
                                                            aria-label="Estimated payment date start"
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>To</span>
                                                        <input
                                                            type="date"
                                                            value={paymentDateRange.end}
                                                            min={paymentDateRange.start || undefined}
                                                            onChange={(event) => setPaymentDateRange((current) => ({
                                                                ...current,
                                                                end: event.target.value,
                                                            }))}
                                                            aria-label="Estimated payment date end"
                                                        />
                                                    </label>
                                                </div>
                                            ) : column.key === 'accountingPaymentDate' ? (
                                                <div className={styles.dateRangeFilter}>
                                                    <select
                                                        className={styles.datePresenceFilter}
                                                        value={accountingPaymentDatePresence}
                                                        onChange={(event) => setAccountingPaymentDatePresence(event.target.value)}
                                                        aria-label="Filter payment date presence"
                                                    >
                                                        <option value="all">All dates</option>
                                                        <option value="has">Nonempty</option>
                                                        <option value="none">Empty</option>
                                                    </select>
                                                    <label>
                                                        <span>From</span>
                                                        <input
                                                            type="date"
                                                            value={accountingPaymentDateRange.start}
                                                            max={accountingPaymentDateRange.end || undefined}
                                                            onChange={(event) => setAccountingPaymentDateRange((current) => ({
                                                                ...current,
                                                                start: event.target.value,
                                                            }))}
                                                            aria-label="Payment date start"
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>To</span>
                                                        <input
                                                            type="date"
                                                            value={accountingPaymentDateRange.end}
                                                            min={accountingPaymentDateRange.start || undefined}
                                                            onChange={(event) => setAccountingPaymentDateRange((current) => ({
                                                                ...current,
                                                                end: event.target.value,
                                                            }))}
                                                            aria-label="Payment date end"
                                                        />
                                                    </label>
                                                </div>
                                            ) : column.key === 'amount' ? (
                                                <div className={styles.amountRangeFilter}>
                                                    <label>
                                                        <span>Min</span>
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            value={amountRange.min}
                                                            max={amountRange.max || undefined}
                                                            onChange={(event) => setAmountRange((current) => ({
                                                                ...current,
                                                                min: event.target.value,
                                                            }))}
                                                            aria-label="Minimum sale amount in dollars"
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>Max</span>
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            value={amountRange.max}
                                                            min={amountRange.min || undefined}
                                                            onChange={(event) => setAmountRange((current) => ({
                                                                ...current,
                                                                max: event.target.value,
                                                            }))}
                                                            aria-label="Maximum sale amount in dollars"
                                                        />
                                                    </label>
                                                </div>
                                            ) : column.key === 'balanceDue' ? (
                                                <div className={styles.amountRangeFilter}>
                                                    <label>
                                                        <span>Min</span>
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            value={balanceDueRange.min}
                                                            max={balanceDueRange.max || undefined}
                                                            onChange={(event) => setBalanceDueRange((current) => ({
                                                                ...current,
                                                                min: event.target.value,
                                                            }))}
                                                            aria-label="Minimum balance due in dollars"
                                                        />
                                                    </label>
                                                    <label>
                                                        <span>Max</span>
                                                        <input
                                                            type="number"
                                                            step="0.01"
                                                            value={balanceDueRange.max}
                                                            min={balanceDueRange.min || undefined}
                                                            onChange={(event) => setBalanceDueRange((current) => ({
                                                                ...current,
                                                                max: event.target.value,
                                                            }))}
                                                            aria-label="Maximum balance due in dollars"
                                                        />
                                                    </label>
                                                </div>
                                            ) : column.key === 'paymentNotes' ? (
                                                <div className={styles.paymentNotesFilter}>
                                                    <select
                                                        className={styles.columnFilter}
                                                        value={paymentNotesPresence}
                                                        onChange={(event) => setPaymentNotesPresence(event.target.value)}
                                                        aria-label="Filter jobs by payment note presence"
                                                    >
                                                        <option value="all">All</option>
                                                        <option value="has">Nonempty</option>
                                                        <option value="none">Empty</option>
                                                    </select>
                                                    <input
                                                        className={styles.columnFilter}
                                                        type="search"
                                                        value={paymentNotesContains}
                                                        onChange={(event) => setPaymentNotesContains(event.target.value)}
                                                        placeholder="Filter"
                                                        aria-label="Filter payment notes by text"
                                                    />
                                                </div>
                                            ) : MULTI_SELECT_FILTER_KEYS.has(column.key) ? (
                                                <div className={styles.multiSelectFilter}>
                                                    <button
                                                        className={styles.multiSelectTrigger}
                                                        type="button"
                                                        popovertarget={`filter-options-${column.key}`}
                                                        style={{ anchorName: `--filter-${column.key}` }}
                                                    >
                                                        {allOptionsSelected ? 'All selected' : `${selectedOptions.length} selected`}
                                                    </button>
                                                    <div
                                                        id={`filter-options-${column.key}`}
                                                        className={styles.multiSelectOptions}
                                                        popover="auto"
                                                        style={{ positionAnchor: `--filter-${column.key}` }}
                                                    >
                                                        <label>
                                                            <input
                                                                type="checkbox"
                                                                checked={allOptionsSelected}
                                                                onChange={() => setColumnFilters((current) => ({
                                                                    ...current,
                                                                    [column.key]: allOptionsSelected ? [] : null,
                                                                }))}
                                                            />
                                                            Select All
                                                        </label>
                                                        {filterOptions.map((value) => (
                                                            <label key={value}>
                                                                <input
                                                                    type="checkbox"
                                                                    checked={selectedOptions.includes(value)}
                                                                    onChange={() => setColumnFilters((current) => {
                                                                        const currentOptions = Array.isArray(current[column.key])
                                                                            ? current[column.key]
                                                                            : filterOptions;
                                                                        const nextSelected = new Set(currentOptions);
                                                                        if (nextSelected.has(value)) {
                                                                            nextSelected.delete(value);
                                                                        } else {
                                                                            nextSelected.add(value);
                                                                        }
                                                                        const nextOptions = filterOptions.filter((option) => nextSelected.has(option));
                                                                        return {
                                                                            ...current,
                                                                            [column.key]: nextOptions.length === filterOptions.length
                                                                                ? null
                                                                                : nextOptions,
                                                                        };
                                                                    })}
                                                                />
                                                            {value === EMPTY_VALUE
                                                                ? '(Blank)'
                                                                : value}
                                                        </label>
                                                        ))}
                                                    </div>
                                                </div>
                                            ) : NO_COLUMN_FILTER_KEYS.has(column.key) ? null : (
                                                <select
                                                    className={styles.columnFilter}
                                                    value={columnFilters[column.key] || ALL_VALUES}
                                                    onChange={(event) => setColumnFilters((current) => ({
                                                        ...current,
                                                        [column.key]: event.target.value,
                                                    }))}
                                                    aria-label={`Filter by ${column.label}`}
                                                >
                                                    <option value={ALL_VALUES}>All</option>
                                                    {hasEmptyValues && <option value={EMPTY_VALUE}>(Blank)</option>}
                                                    {options.map((value) => (
                                                        <option key={value} value={value}>
                                                            {value}
                                                        </option>
                                                    ))}
                                                </select>
                                            )}
                                        </th>
                                    );
                                })}
                                <th className={styles.selectionColumn} scope="col">
                                    Select
                                    <select
                                        className={styles.selectionFilter}
                                        value={selectionFilter}
                                        onChange={(event) => setSelectionFilter(event.target.value)}
                                        aria-label="Filter jobs by selection"
                                    >
                                        <option value="all">All</option>
                                        <option value="selected">Selected</option>
                                    </select>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredJobs.map((job) => {
                                const paymentStatusClass = getPaymentStatusClass(job);
                                const balanceDue = getBalanceDue(job);
                                const formattedBalanceDue = balanceDue === null ? '' : formatCurrency(String(balanceDue));
                                const rowStatusClass = paymentStatusClass || 'statusUncolored';
                                const rowClasses = `${styles.jobRow} ${styles[rowStatusClass]}`;
                                return (
                                    <tr
                                        key={job.id}
                                        className={rowClasses}
                                        style={getJobRowStyle(job)}
                                    >
                                        {visibleColumns.map((column) => {
                                            const cellClasses = [
                                                column.key === 'amount' || column.key === 'balanceDue' ? styles.amount : '',
                                                column.key === 'status' && paymentStatusClass ? styles[paymentStatusClass] : '',
                                                column.key === 'status' && !paymentStatusClass ? styles.uncoloredStatus : '',
                                            ].filter(Boolean).join(' ');
                                            const paymentNotesTooltipId = `payment-notes-${job.id}`;
                                            return (
                                                <td key={column.key} className={cellClasses}>
                                                    {column.key === 'pipelineItemId' ? (
                                                        job.pipelineItemId && job.contactId && (
                                                            <a
                                                                className={styles.pipelineLink}
                                                                href={`https://account.lessannoyingcrm.com/app/contact?ContactId=${encodeURIComponent(job.contactId)}#pipeline-item?PipelineItemId=${encodeURIComponent(job.pipelineItemId)}`}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                title={`Open ${job.customer || 'sale'} in LACRM`}
                                                            >
                                                                Open
                                                            </a>
                                                        )
                                                    ) : column.key === 'paymentNotes' ? (
                                                        job.paymentNotes && (
                                                            <span
                                                                className={styles.paymentNotesTrigger}
                                                                tabIndex={0}
                                                                title={job.paymentNotes}
                                                                aria-label="Show payment notes"
                                                                aria-describedby={paymentNotesTooltipId}
                                                            >
                                                                View notes
                                                                <span
                                                                    id={paymentNotesTooltipId}
                                                                    className={styles.paymentNotesTooltip}
                                                                    role="tooltip"
                                                                >
                                                                    {job.paymentNotes}
                                                                </span>
                                                            </span>
                                                        )
                                                    ) : column.key === 'balanceDue' ? (
                                                        formattedBalanceDue
                                                    ) : column.key === 'customer'
                                                        ? formatCustomerName(job.customer)
                                                        : column.key.endsWith('Date')
                                                            ? formatDate(job[column.key])
                                                            : job[column.key]}
                                                </td>
                                            );
                                        })}
                                        <td className={styles.selectionColumn}>
                                            <input
                                                type="checkbox"
                                                checked={selectedJobIds.has(job.id)}
                                                disabled={loading}
                                                onChange={(event) => setSelectedJobIds((current) => {
                                                    const next = new Set(current);
                                                    if (event.target.checked) {
                                                        next.add(job.id);
                                                    } else {
                                                        next.delete(job.id);
                                                    }
                                                    return next;
                                                })}
                                                aria-label={`Select ${job.customer || 'job'}`}
                                            />
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {filteredJobs.length === 0 && (
                        <div className={styles.message}>No jobs match the selected month, column filters, or search.</div>
                    )}
                </div>
            )}
        </section>
    );
}
