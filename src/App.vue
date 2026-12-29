<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import {
  BookOpen,
  Download,
  FileSpreadsheet,
  FilePlus2,
  GripVertical,
  Info,
  Languages,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
  Wifi
} from '@lucide/vue'
import ExcelJS from 'exceljs'
import initSqlJs from 'sql.js'
import sqlWasmUrl from 'sql.js/dist/sql-wasm.wasm?url'
import { BrowserBridgeWebSocket, detectBrowserBridge } from './services/browserBridge'
import {
  FmoClient,
  FmoEventsClient,
  getAddressWarning,
  getProtocolFromAddress,
  isValidHostAddress,
  normalizeHost
} from './services/fmoClient'
import { gridToAddressText, isMaidenheadGrid } from './services/gridAddress'
import { getExcelColumns } from './services/excelColumns'
import { fetchHamboxLastHeard } from './services/hamboxClient'
import { localizeBmQth } from './services/localizedAddress'
import { fetchAppUpdate } from './services/appUpdate'
import { resolveStationLocation } from './services/stationLocation'
import { initialAutoRefresh } from './services/monitorSettings'
import { localDirectory, webDirectory, monitorIds, resolveDmrCandidate } from './services/dmrDirectory'
import { isTauri } from '@tauri-apps/api/core'
import { check as checkNativeUpdate } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { canonicalizeMonitoredCallsign, inferMonitoredMode } from './services/callsign'
import { fetchMmdvmLastHeard } from './services/mmdvmClient'
import {
  fetchYsfDashboard,
  fetchYsfReflectors,
  getVerifiedChinaYsfReflectors,
  getYsfDashboardStatus
} from './services/ysfClient'
import { fetchDstarLastHeard, getVerifiedChinaDstarRooms } from './services/dstarClient'
import {
  assignMissingRecordSerials,
  getNextRecordSerial,
  normalizeRecordSerial,
  reorderRecordSequence
} from './services/recordSerial'

const STORAGE_KEY = 'ham-net-checkin-records-v1'
const PROFILE_KEY = 'ham-net-checkin-profiles-v1'
const PROFILE_DIRTY_KEY = 'ham-net-checkin-profile-dirty-v1'
const PROFILE_SYNC_CONFIG_KEY = 'ham-net-checkin-profile-sync-v1'
const FMO_CONFIG_KEY = 'ham-net-checkin-fmo-config-v1'
const ACTIVITY_CONFIG_KEY = 'ham-net-checkin-activity-config-v1'
const LANGUAGE_KEY = 'ham-net-checkin-language-v1'
const CLIENT_TELEMETRY_KEY = 'ham-net-checkin-client-telemetry-v1'
const CLIENT_INSTALL_ID_KEY = 'ham-net-checkin-install-id-v1'
const CONTROL_TX_STALE_MS = {
  bm: 6000,
  hambox: 3500,
  mmdvm: 4500,
  default: 1200
}
const MMDVM_CONTROL_TX_MAX_AGE_MS = 125 * 1000
const PUBLIC_WEB_LIMITS = {
  durationMs: 75 * 60 * 1000,
  resetWindowMs: 24 * 60 * 60 * 1000,
  maxActivities: 1,
  maxRecords: 80,
  maxExcelDownloads: 1,
  maxAdifDownloads: 1
}
const DEFAULT_MMDVM_HOST = '192.168.31.119'
const LEGACY_DEFAULT_MMDVM_HOST = '192.168.3.65'
const DEFAULT_HAMBOX_HOST = '192.168.31.120'
const PUBLIC_WEB_SESSION_KEY = 'ham-net-checkin-public-session-v1'
const LOCAL_ACTIVITY_ID_KEY = 'ham-net-checkin-current-activity-id'
const isBootingLocalWebViewShell = () =>
  window.location.protocol !== 'file:' &&
  (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
  window.location.port === '37175'
const initialActivityId =
  new URLSearchParams(window.location.search).get('activity') ||
  (isBootingLocalWebViewShell() ? localStorage.getItem(LOCAL_ACTIVITY_ID_KEY) || '' : '')
const currentActivityId = ref(initialActivityId)
const telemetrySessionStartedAt = Date.now()
const scopedKey = (key) => (currentActivityId.value ? `${key}:${currentActivityId.value}` : key)
const serverBasePath = window.location.pathname.startsWith('/checkin') ? '/checkin' : ''
const serverApiPath = (path) => `${serverBasePath}${path}`
const getDefaultSharedProfileApiBase = () => {
  const hostname = window.location.hostname
  if ((hostname === '127.0.0.1' || hostname === 'localhost') && window.location.port === '5173') {
    return 'http://127.0.0.1:37173'
  }
  return 'https://fmo.bh1jss.net/checkin'
}
const sharedProfileApiBase = import.meta.env.VITE_SHARED_PROFILE_API_BASE || getDefaultSharedProfileApiBase()
const sharedProfileApiPath = (path) =>
  isPublicWebVersion.value ? serverApiPath(path) : `${sharedProfileApiBase}${path}`
const authorQrCodeUrl = `${serverBasePath}/author-wechat-qrcode.jpg`
const appVersion = 'V1.04.05'
const availableUpdate = shallowRef(null)
const updateStatus = ref('')
const updateConfirmOpen = ref(false)
const updateInstalling = ref(false)
let updateRetryTimer
let checkingUpdate = false
const checkAppUpdate = async (manual = false, retry = !manual) => {
  if (checkingUpdate || updateInstalling.value) return
  checkingUpdate = true
  clearTimeout(updateRetryTimer)
  try {
    updateStatus.value = manual ? '正在检查更新…' : ''
    availableUpdate.value = isTauri() ? await checkNativeUpdate() : await fetchAppUpdate(__APP_VERSION__)
    updateStatus.value = availableUpdate.value ? '' : (manual ? '当前已是最新版本' : '')
  } catch {
    updateStatus.value = manual ? '暂时无法检查更新，请稍后重试' : ''
    if (retry) updateRetryTimer = setTimeout(() => checkAppUpdate(false, false), 30000)
  } finally {
    checkingUpdate = false
  }
}
const installAppUpdate = async () => {
  if (!availableUpdate.value?.downloadAndInstall || updateInstalling.value) return
  updateConfirmOpen.value = false
  updateInstalling.value = true
  try {
    localStorage.setItem('ham-before-update-backup', JSON.stringify({ at: new Date().toISOString(), data: Object.fromEntries(Object.keys(localStorage).filter(key => key.startsWith('ham-net-checkin-records-v1') || key.startsWith('ham-net-checkin-activity-config-v1')).map(key => [key, localStorage.getItem(key)])) }))
    let downloaded = 0
    await availableUpdate.value.downloadAndInstall(event => {
      if (event.event === 'Started') updateStatus.value = '正在下载更新…'
      if (event.event === 'Progress') { downloaded += event.data.chunkLength; updateStatus.value = `已下载 ${(downloaded / 1048576).toFixed(1)} MB` }
      if (event.event === 'Finished') updateStatus.value = '下载完成，正在校验并安装…'
    })
    await relaunch()
  } catch {
    updateStatus.value = '更新失败，当前版本可继续使用。请重试或从官网下载。'
  } finally { updateInstalling.value = false }
}

const i18nMessages = {
  zh: {
    appTitle: '台网点名主控台',
    localVersionContact: '本地版下载',
    desktopDownloadTitle: '下载本地版',
    desktopDownloadHint: '本地版支持完整监听源与本地设备接入。请选择适合系统的版本下载。',
    desktopDownloadWin64: 'Win64 安装版',
    desktopDownloadMacOS: 'MacOS 版本',
    desktopDownloadBrowserBridge: '浏览器插件',
    desktopDownloadChecksum: '下载校验文件',
    recorded: '已记录',
    nextRecord: '当前序号',
    setRecordedTitle: '点击设置已记录条数',
    activityName: '台网活动名称',
    controlCallsign: '主控呼号',
    controlQth: '主控 QTH',
    controlDevice: '主控设备',
    controlAntenna: '主控天线',
    controlPower: '主控功率',
    openManual: '打开使用说明书',
    switchLanguage: '切换语言',
    saveCurrent: '保存当前点名表格',
    saving: '保存中',
    save: '保存',
    autoSave: '自动保存',
    newActivity: '新建',
    editRecord: '编辑记录',
    cancelEdit: '取消编辑',
    prefix: '前缀',
    number: '数字',
    callsignRequired: '呼号 *',
    clearPrefix: '清空前缀',
    clearCallsign: '清空呼号',
    sync: '同步',
    syncing: '同步中',
    register: '注册',
    waitingConfirm: '备选区',
    waitingConfirmEmpty: '备选区为空',
    clearWaitingConfirm: '清空备选区',
    deviceName: '使用设备名称',
    mode: '模式',
    power: '功率',
    signal: '信号报告',
    antenna: '天线',
    remarks: '备注',
    clearField: '清空',
    saveChanges: '保存修改',
    addRecord: '添加记录',
    searchRecords: '搜索已记录呼号、QTH、设备、备注',
    clearSearch: '清空搜索',
    exportExcel: '导出 Excel',
    excelColumnsTitle: '选择此次导出的列',
    excelColumnsHint: '仅影响本次手动导出；自动保存仍会包含全部列。',
    exportNow: '导出',
    selectAll: '全选',
    cancelSelect: '取消',
    deleteSelected: '删除选中',
    exportAdif: '导出 ADIF',
    serial: '序号',
    callsign: '呼号',
    time: '时间',
    device: '设备',
    selected: '选',
    noRecords: '暂无记录',
    monitorSource: '监听源',
    mmdvmTimeslot: '时隙',
    mmdvmTimeslotAll: '全部',
    localProxy: '本地代理',
    localProxyConnected: '本地代理已连接',
    localProxyDisconnected: '本地代理未启用',
    localProxySetup: '下载启用',
    browserBridgeInstallGuide: '安装方法',
    browserBridgeSetupPrompt: '已导入验证密钥。访问本地 FMO / MMDVM / HAMBOX 前，请下载并启用 Chrome / Edge 浏览器插件。',
    browserBridgeStatusReady: '插件已连接',
    browserBridgeStatusMissing: '插件未启用',
    browserBridgeStatusChecking: '插件检测中',
    browserBridgeButton: '插件',
    browserBridgeOpenDownload: '浏览器插件下载与安装说明',
    localProxyHint: '用于网页版读取本地 FMO / MMDVM / HAMBOX',
    localProxyApprovalRequired: '网页版本地设备访问需注册并通过作者审核',
    protocol: '协议',
    auto: '自动',
    refresh: '刷新',
    noRecentQso: '暂无最近通联',
    controlTx: '主控发射',
    transmitting: '正在发射！',
    waitingControl: '等待监听到主控呼号',
    setRecordedCount: '设置已记录条数',
    recordedCount: '已记录多少条',
    close: '关闭',
    cancel: '取消',
    saveSetting: '保存设置',
    serialHint: '保存后，当前序号会自动从已记录条数的下一条开始；已有记录不会重新编号。',
    sharedProfileRegister: '共享呼号资料库注册',
    registrationCallsign: '注册呼号',
    cracCertificate: 'CRAC 操作证书号',
    registrationQth: '常用 QTH',
    registrationRepeater: '常用服务器',
    submitReview: '提交审核',
    wechatContact: '微信联系',
    importProfileKey: '导入验证密钥',
    exportProfileKey: '导出验证密钥',
    enableSync: '开启同步',
    registerHint: '提交后需等待作者在后台审核，通过后获得验证密钥文件。导入验证密钥后，即可开启共享呼号资料库同步。',
    aboutTitle: '关于台网点名主控台',
    aboutText1: '台网点名主控台用于业余无线电台网活动记录，支持从 FMO、MMDVM、HAMBOX、BM DMR 等监听源选取友台，快速登记呼号、QTH、设备、功率、模式和信号报告，并导出 Excel 与 ADIF 台网日志。',
    aboutText2: '本软件由 BH1JSS 机婶婶贡献。网络版连接本地设备需要浏览器插件并有延迟，强烈建议使用本地版。',
    githubProject: 'GitHub 项目',
    contactAuthor: '联系作者',
    anonymousTelemetry: '允许匿名使用统计',
    anonymousTelemetryNotice: '此统计仅用于改善软件体验',
    footerAbout: '关于',
    footerCredit: '台网点名主控台 由 BH1JSS 机婶婶 贡献',
    profileEnabled: '已启用呼号数据库',
    profileDisabled: '启用呼号数据库',
    languageNotice: '已切换到中文界面。',
    qthPlaceholder: '北京海淀 / OM89...',
    devicePlaceholder: '如意通 6900DMR',
    antennaPlaceholder: '车载 / GP / 八木',
    remarksPlaceholder: '热点 / 直频 / 首次参加',
    controlQthPlaceholder: '北京 海淀',
    controlDevicePlaceholder: 'MMDVM / 车台 / 手台',
    controlAntennaPlaceholder: 'GP / 车载 / 八木',
    controlPowerPlaceholder: 'L / 25W',
    repeaterPlaceholder: 'DMR TG组/反射器 / 本地中继 / FMO服务器',
    sourceFieldLabels: {
      fmo: 'FMO 地址',
      mmdvm: 'MMDVM 地址',
      hambox: 'HAMBOX 地址',
      bm: 'BM 通话组',
      ysf: 'YSF 反射器',
      fcs: 'FCS 反射器',
      dstar: 'D-Star / XLX 反射器',
      p25: 'P25 反射器',
      nxdn: 'NXDN 反射器'
    },
    sourcePending: '监听功能待开放'
  },
  en: {
    appTitle: 'Net Check-in Console',
    localVersionContact: 'Desktop Download',
    desktopDownloadTitle: 'Download Desktop App',
    desktopDownloadHint: 'The desktop app supports full monitor sources and local device access. Choose the build for your system.',
    desktopDownloadWin64: 'Win64 installer',
    desktopDownloadMacOS: 'MacOS version',
    desktopDownloadBrowserBridge: 'Browser extension',
    desktopDownloadChecksum: 'Checksum file',
    recorded: 'Logged',
    nextRecord: 'Current serial',
    setRecordedTitle: 'Set the number of logged records',
    activityName: 'Net Activity',
    controlCallsign: 'OP Call',
    controlQth: 'OP QTH',
    controlDevice: 'OP Rig',
    controlAntenna: 'OP Ant.',
    controlPower: 'OP Power',
    openManual: 'Open user manual',
    switchLanguage: 'Switch language',
    saveCurrent: 'Save current log',
    saving: 'Saving',
    save: 'Save',
    autoSave: 'Auto Save',
    newActivity: 'New',
    editRecord: 'Edit Record',
    cancelEdit: 'Cancel edit',
    prefix: 'Prefix',
    number: 'Number',
    callsignRequired: 'Callsign *',
    clearPrefix: 'Clear prefix',
    clearCallsign: 'Clear callsign',
    sync: 'Sync',
    syncing: 'Syncing',
    register: 'Register',
    waitingConfirm: 'Candidate Queue',
    waitingConfirmEmpty: 'Candidate queue is empty',
    clearWaitingConfirm: 'Clear candidate queue',
    deviceName: 'Radio / Device',
    mode: 'Mode',
    power: 'Power',
    signal: 'Report',
    antenna: 'Antenna',
    remarks: 'Notes',
    clearField: 'Clear',
    saveChanges: 'Save Changes',
    addRecord: 'Add Record',
    searchRecords: 'Search callsign, QTH, device, notes',
    clearSearch: 'Clear search',
    exportExcel: 'Export Excel',
    excelColumnsTitle: 'Choose columns for this export',
    excelColumnsHint: 'Only this manual export is affected. Auto Save keeps every column.',
    exportNow: 'Export',
    selectAll: 'Select All',
    cancelSelect: 'Cancel',
    deleteSelected: 'Delete selected',
    exportAdif: 'Export ADIF',
    serial: 'No.',
    callsign: 'Callsign',
    time: 'Time',
    device: 'Device',
    selected: 'Sel.',
    noRecords: 'No records',
    monitorSource: 'Source',
    mmdvmTimeslot: 'Slot',
    mmdvmTimeslotAll: 'All',
    localProxy: 'Local proxy',
    localProxyConnected: 'Local proxy connected',
    localProxyDisconnected: 'Local proxy not enabled',
    localProxySetup: 'Download / enable',
    browserBridgeInstallGuide: 'Install guide',
    browserBridgeSetupPrompt: 'Verification key imported. Download and enable the Chrome / Edge extension before accessing local FMO / MMDVM / HAMBOX devices.',
    browserBridgeStatusReady: 'Extension connected',
    browserBridgeStatusMissing: 'Extension not enabled',
    browserBridgeStatusChecking: 'Checking extension',
    browserBridgeButton: 'Plugin',
    browserBridgeOpenDownload: 'Browser extension download and setup',
    localProxyHint: 'For web access to local FMO / MMDVM / HAMBOX',
    localProxyApprovalRequired: 'Web local-device access requires approved registration',
    protocol: 'Protocol',
    auto: 'Auto',
    refresh: 'Refresh',
    noRecentQso: 'No recent QSOs',
    controlTx: 'OP TX',
    transmitting: 'Transmitting!',
    waitingControl: 'Waiting for OP callsign',
    setRecordedCount: 'Set Logged Count',
    recordedCount: 'Number already logged',
    close: 'Close',
    cancel: 'Cancel',
    saveSetting: 'Save Setting',
    serialHint: 'After saving, the current serial automatically starts at the next number; existing records are not renumbered.',
    sharedProfileRegister: 'Shared Callsign DB Registration',
    registrationCallsign: 'Registration Callsign',
    cracCertificate: 'CRAC Certificate No.',
    registrationQth: 'Common QTH',
    registrationRepeater: 'Common Server',
    submitReview: 'Submit',
    wechatContact: 'WeChat',
    importProfileKey: 'Import Key',
    exportProfileKey: 'Export Key',
    enableSync: 'Enable Sync',
    registerHint: 'Submit for author review. After approval, import the verification key to enable shared callsign database sync.',
    aboutTitle: 'About Net Check-in Console',
    aboutText1: 'HAM Net Check-in Console helps the OP record amateur radio check-ins. It can pick candidates from FMO, MMDVM, HAMBOX and BM DMR, then export Excel and ADIF net logs.',
    aboutText2: 'Contributed by BH1JSS. Connecting local devices from the web version requires the browser plugin and may introduce latency. The desktop app is strongly recommended.',
    githubProject: 'GitHub',
    contactAuthor: 'Contact',
    anonymousTelemetry: 'Allow anonymous usage statistics',
    anonymousTelemetryNotice: '此统计仅用于改善软件体验',
    footerAbout: 'About',
    footerCredit: 'HAM Net Check-in Console by BH1JSS',
    profileEnabled: 'Callsign DB enabled',
    profileDisabled: 'Enable callsign DB',
    languageNotice: 'Switched to English interface.',
    qthPlaceholder: 'Beijing / OM89...',
    devicePlaceholder: 'Radio model',
    antennaPlaceholder: 'Mobile / GP / Yagi',
    remarksPlaceholder: 'Hotspot / Simplex / First check-in',
    controlQthPlaceholder: 'Beijing',
    controlDevicePlaceholder: 'MMDVM / Mobile / HT',
    controlAntennaPlaceholder: 'GP / Mobile / Yagi',
    controlPowerPlaceholder: 'L / 25W',
    repeaterPlaceholder: 'DMR TG / reflector / repeater / FMO server',
    sourceFieldLabels: {
      fmo: 'FMO Host',
      mmdvm: 'MMDVM Host',
      hambox: 'HAMBOX Host',
      bm: 'BM Talkgroup',
      ysf: 'YSF Reflector',
      fcs: 'FCS Reflector',
      dstar: 'D-Star / XLX Reflector',
      p25: 'P25 Reflector',
      nxdn: 'NXDN Reflector'
    },
    sourcePending: 'Monitoring not available yet'
  }
}

const language = ref(localStorage.getItem(LANGUAGE_KEY) === 'en' ? 'en' : 'zh')
const t = (key) => i18nMessages[language.value]?.[key] ?? i18nMessages.zh[key] ?? key
const i18nText = (zh, en) => (language.value === 'en' ? en : zh)
const userManualUrl = computed(() =>
  `${serverBasePath}/${language.value === 'en' ? 'ham-checkin-v1.04-user-manual-en.html' : 'ham-checkin-v1.04-user-manual.html'}`
)
const browserBridgeDownloadUrl = 'https://fmo.bh1jss.net/downloads/ham-checkin/HAM-Checkin-1.01.2-Browser-Bridge.zip'
const desktopDownloadLinks = computed(() => [
  {
    label: t('desktopDownloadWin64'),
    href: 'https://fmo.bh1jss.net/downloads/ham-checkin/HAM-Checkin-1.04.05-Win64-Setup.exe'
  },
  {
    label: t('desktopDownloadMacOS'),
    href: 'https://fmo.bh1jss.net/downloads/ham-checkin/HAM-Checkin-1.04.05-macOS.dmg'
  },
  {
    label: t('desktopDownloadChecksum'),
    href: 'https://fmo.bh1jss.net/downloads/ham-checkin/SHA256SUMS-HAM-Checkin-1.04.05.txt'
  }
])
const sourceFieldLabel = (source) =>
  i18nMessages[language.value]?.sourceFieldLabels?.[source.value] || source.fieldLabel
const sourcePlaceholder = (source) =>
  source.addressKind === 'network' ? t('sourcePending') : source.placeholder
const sourceDisplayName = (source) => sourceFieldLabel(source)
const monitorSourceOptionLabel = (source) => {
  return sourceDisplayName(source)
}
const candidateSourceLabel = (label) => {
  const value = String(label || '')
  if (language.value !== 'en') return value
  return (
    {
      最近通联: 'Recent QSO',
      正在通联: 'On Air',
      最近发言: 'Recent Talk',
      正在发言: 'Speaking',
      BM最近通联: 'BM Recent QSO',
      BM实时: 'BM Live',
      BM网络: 'BM Network',
      'HAMBOX 实时': 'HAMBOX Live'
    }[value] || value.replace('实时', 'Live')
  )
}

const formatLocalDate = (date = new Date()) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const formatSystemClock = (date = new Date()) => {
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `${formatLocalDate(date)} ${hours}:${minutes}:${seconds}`
}

const getDefaultActivityName = () => i18nText(`台网活动 ${formatLocalDate()}`, `Net Activity ${formatLocalDate()}`)

const nowForInput = () => {
  const date = new Date()
  const offsetMs = date.getTimezoneOffset() * 60000
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16)
}

const emptyForm = () => ({
  prefix: '',
  callsign: '',
  time: nowForInput(),
  qth: '',
  device: '',
  antenna: '原装',
  power: 'L',
  mode: '',
  signal: '59',
  remarks: ''
})

const records = ref([])
const profiles = ref([])
const dirtyProfileCallsigns = ref([])
const form = reactive(emptyForm())
const editingId = ref(null)
const searchText = ref('')
const selectedRecordIds = ref([])
const draggedRecordId = ref('')
const dragOverRecordId = ref('')
const recordEditorOpen = ref(false)
const editingRecordId = ref('')
const editDraft = reactive(emptyForm())
const autocompleteState = reactive({
  target: '',
  key: '',
  activeIndex: -1,
  closeTimer: null
})
const autoSaveEnabled = ref(false)
const excelFileHandle = ref(null)
const excelSaving = ref(false)
const autoSaveTimer = ref(null)
const serverSaveAvailable = ref(false)
const authorQrOpen = ref(false)
const desktopDownloadOpen = ref(false)
const browserBridgeGuideOpen = ref(false)
const aboutOpen = ref(false)
const stagedFmoCandidates = ref([])
const clientTelemetryEnabled = ref(localStorage.getItem(CLIENT_TELEMETRY_KEY) !== 'false')
const profileRegistrationOpen = ref(false)
const systemClock = ref(new Date())
const systemClockTimer = ref(null)
const serialEditorOpen = ref(false)
const serialEditorDraft = ref('')
const excelColumnSelectorOpen = ref(false)
const manualExcelColumns = reactive({
  antenna: true,
  power: true,
  mode: true
})
const publicSession = reactive({
  startedAt: Date.now(),
  activityId: initialActivityId || 'default',
  activityIds: [initialActivityId || 'default'],
  excelDownloads: 0,
  adifDownloads: 0
})
const profileSyncConfig = reactive({
  enabled: false,
  registrationCallsign: '',
  cracCertificate: '',
  registrationQth: '',
  registrationRepeater: '',
  verificationCode: '',
  profileKey: '',
  lastPulledAt: '',
  lastPushedAt: ''
})
const profileSyncStatus = ref('')
const profileSyncBusy = ref(false)
const profileSyncTimer = ref(null)
const profileSyncDebounceTimer = ref(null)
const publicSessionTimer = ref(null)
const clientTelemetryTimer = ref(null)
const authorQrTitle = ref(i18nText('联系作者', 'Contact Author'))
const authorQrHint = ref(i18nText('请使用微信扫码', 'Scan with WeChat'))
const fileInput = ref(null)
const dbFileInput = ref(null)
const profileKeyFileInput = ref(null)
const notice = ref('')
const noticePosition = ref('bottom')
const fmoCandidates = ref([])
const fmoLogCandidates = ref([])
const fmoSpeakingHistory = ref([])
const fmoStatus = ref(i18nText('未连接', 'Not connected'))
const currentRelayName = ref(i18nText('当前中继/服务器', 'Current Repeater / Server'))
const controlTxInfo = ref(null)
const controlTxClearTimer = ref(null)
const lastTopControlCandidateKey = ref('')
const lastMmdvmControlActivityKey = ref('')
const fmoRefreshing = ref(false)
const fmoClient = ref(null)
const fmoEventsClient = ref(null)
const fmoApiWarningShownAt = ref(0)
const bmSocket = ref(null)
const fmoRefreshTimer = ref(null)
const monitorRestartTimer = ref(null)
const monitorRequestId = ref(0)
const currentLiveCallsign = ref('')
const localProxyStatus = ref('unknown')
const localProxyCheckedAt = ref(0)
const browserBridgeAvailable = ref(false)
const previousMonitorSource = ref('fmo')
const bmDeviceCache = new Map()
const mmdvmTimeslotTargets = reactive({
  host: '',
  TS1: '',
  TS2: ''
})
const fmoConfig = reactive({
  source: 'fmo',
  host: '',
  mmdvmHost: DEFAULT_MMDVM_HOST,
  mmdvmTimeslot: 'all',
  hamboxHost: DEFAULT_HAMBOX_HOST,
  localProxyEnabled: false,
  localProxyUrl: 'http://127.0.0.1:37174',
  bmTalkgroup: '46001',
  networkTarget: '',
  protocol: 'ws',
  fromCallsign: '',
  autoRefresh: false
})
const activityConfig = reactive({
  name: getDefaultActivityName(),
  controlCallsign: '',
  controlQth: '',
  controlDevice: '',
  controlAntenna: '',
  controlPower: '',
  serialStart: 1,
  nextSerial: null
})

const modeOptions = ['FM', 'SSB', 'CW', 'DMR', 'C4FM', 'D-STAR', 'FT8']
const antennaOptions = ['原装', '车载', 'GP', '八木']
const quickPowerOptions = ['5W', '10W', '25W', '50W']
const FIRST_TIME_REMARK = '首次参与'
const mmdvmTimeslotOptions = ['all', 'TS1', 'TS2']
const monitorSourceOptions = [
  {
    value: 'fmo',
    label: 'FMO',
    fieldLabel: 'FMO 地址',
    placeholder: '192.168.40.3',
    addressKind: 'fmo'
  },
  {
    value: 'mmdvm',
    label: 'MMDVM',
    fieldLabel: 'MMDVM 地址',
    placeholder: DEFAULT_MMDVM_HOST,
    addressKind: 'mmdvm'
  },
  {
    value: 'hambox',
    label: 'HAMBOX',
    fieldLabel: 'HAMBOX 地址',
    placeholder: '192.168.31.120',
    addressKind: 'hambox'
  },
  {
    value: 'bm',
    label: 'BM DMR',
    fieldLabel: 'BM 通话组',
    placeholder: '46001',
    addressKind: 'bm'
  },
  {
    value: 'ysf',
    label: 'YSF',
    fieldLabel: 'YSF 反射器',
    placeholder: '选择 YSF Reflector',
    addressKind: 'network'
  },
  {
    value: 'dstar',
    label: 'D-Star / XLX',
    fieldLabel: 'D-Star / XLX 反射器',
    placeholder: '选择 D-Star / XLX 反射器模块',
    addressKind: 'network'
  },
  {
    value: 'p25',
    label: 'P25',
    fieldLabel: 'P25 反射器',
    placeholder: '监听功能待开发',
    addressKind: 'placeholder'
  },
  {
    value: 'nxdn',
    label: 'NXDN',
    fieldLabel: 'NXDN 反射器',
    placeholder: '监听功能待开发',
    addressKind: 'placeholder'
  },
  {
    value: 'fcs',
    label: 'FCS',
    fieldLabel: 'FCS 反射器',
    placeholder: '监听功能待开发',
    addressKind: 'placeholder'
  }
]
const monitorSourceByValue = Object.fromEntries(
  monitorSourceOptions.map((option) => [option.value, option])
)
const ysfReflectors = ref([])
const chinaNetworkEndpoints = reactive({
  ysf: getVerifiedChinaYsfReflectors().map((row) => ({
    ...row,
    dashboardStatus: 'verified',
    value: row.id,
    label: `${row.id} · ${row.name}${row.description ? ` · ${row.description}` : ''}`
  })),
  dstar: getVerifiedChinaDstarRooms().map((room) => ({
    ...room,
    value: room.id
  }))
})
const networkEndpointOptions = computed(() => chinaNetworkEndpoints[fmoConfig.source] || [])
const currentNetworkEndpoint = computed(() =>
  networkEndpointOptions.value.find((option) => option.value === fmoConfig.networkTarget) || null
)
const isBmBackedNetworkSource = computed(() => Boolean(currentNetworkEndpoint.value?.bmTalkgroup))
const ensureNetworkEndpointSelection = () => {
  const options = networkEndpointOptions.value
  if (!options.length) return
  if (!options.some((option) => option.value === fmoConfig.networkTarget)) {
    fmoConfig.networkTarget = options[0].value
  }
}

const loadYsfReflectors = async () => {
  const rows = await fetchYsfReflectors()
  ysfReflectors.value = rows
  const verified = [
    ...getVerifiedChinaYsfReflectors(),
    ...rows
  ]
    .filter((row) => getYsfDashboardStatus(row) === 'verified')
    .filter((row, index, all) => all.findIndex((item) => item.id === row.id) === index)
    .sort((a, b) => a.number.localeCompare(b.number))
  chinaNetworkEndpoints.ysf = verified.map((row) => ({
    ...row,
    dashboardStatus: 'verified',
    value: row.id,
    label: `${row.id} · ${row.name}${row.description ? ` · ${row.description}` : ''}`
  }))
  ensureNetworkEndpointSelection()
}

const toHalfWidth = (value) =>
  String(value || '')
    .replace(/[\uff01-\uff5e]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')

const sanitizeCallsignInput = (value, { allowSlash = false } = {}) => {
  const pattern = allowSlash ? /[^A-Z0-9/]/g : /[^A-Z0-9]/g
  return toHalfWidth(value).toUpperCase().replace(pattern, '')
}

const normalizeCallsign = (value) => sanitizeCallsignInput(value, { allowSlash: true })

const extractCallsignFromText = (value) => {
  return canonicalizeMonitoredCallsign(value)
}

const getCoreCallsign = (value) => {
  const normalized = normalizeCallsign(value)
  const parts = normalized.split('/').filter(Boolean)
  if (!parts.length) return ''
  if (parts.length === 1) return parts[0]
  const candidates = parts.filter((part) => part.length >= 4 && /[A-Z]/.test(part) && /\d/.test(part))
  return candidates.sort((a, b) => b.length - a.length)[0] || parts.at(-1) || normalized
}

const isSameCoreCallsign = (left, right) => {
  const leftCore = getCoreCallsign(left)
  const rightCore = getCoreCallsign(right)
  return Boolean(leftCore && rightCore && leftCore === rightCore)
}

const normalizePrefix = (value) => {
  const prefix = sanitizeCallsignInput(value).replace(/\/+$/g, '')
  if (/^\d+$/.test(prefix)) return `B${prefix}`
  return prefix
}

const buildCallsignFromParts = (prefixValue, callsignValue) => {
  const prefix = normalizePrefix(prefixValue)
  const callsign = normalizeCallsign(callsignValue).replace(/^\/+/g, '')
  if (!prefix) return callsign
  return callsign ? `${prefix}/${callsign}` : ''
}

const buildRecordCallsign = () => buildCallsignFromParts(form.prefix, form.callsign)

const normalizeCallsignField = (target, key, options = {}) => {
  target[key] = sanitizeCallsignInput(target[key], options)
}

const handleCallsignInput = (event, target, key, options = {}) => {
  if (event?.isComposing) return
  normalizeCallsignField(target, key, options)
}

const handleCallsignCompositionEnd = (target, key, options = {}) => {
  normalizeCallsignField(target, key, options)
}

const clearCallsignField = (target = form) => {
  target.callsign = ''
}

const clearField = (target, key) => {
  if (!target || !key) return
  target[key] = ''
}

const splitRecordCallsign = (value) => {
  const normalized = normalizeCallsign(value)
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length >= 2) {
    return {
      prefix: parts.slice(0, -1).join('/'),
      callsign: parts.at(-1)
    }
  }
  return { prefix: '', callsign: normalized }
}

const formatDisplayTime = (value) => {
  if (!value) return ''
  return value.replace('T', ' ')
}

const formatClock = (value) => {
  const display = formatDisplayTime(value)
  return display ? display.slice(11, 16) : '-'
}

const formatFullDateTime = (value) => {
  const display = formatDisplayTime(value)
  if (!display) return '-'
  const normalized = display.length >= 19 ? display.slice(0, 19) : display
  return normalized.replace('T', ' ')
}

const formatDuration = (seconds) => {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return '-'
  const minutes = Math.floor(value / 60)
  const rest = Math.floor(value % 60)
  return language.value === 'en'
    ? minutes > 0
      ? `${minutes}m ${String(rest).padStart(2, '0')}s`
      : `${rest}s`
    : minutes > 0 ? `${minutes}分${String(rest).padStart(2, '0')}秒` : `${rest}秒`
}

const parseLegacyTime = (value) => {
  if (!value) return nowForInput()
  const match = String(value).match(/(\d{4})年(\d{1,2})月(\d{1,2})日\s+(\d{1,2}):(\d{1,2})/)
  if (match) {
    const [, year, month, day, hour, minute] = match
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
  }
  if (String(value).includes('T')) return String(value).slice(0, 16)
  return nowForInput()
}

const formatTimestamp = (timestamp) => {
  if (!timestamp) return nowForInput()
  const value = Number(timestamp)
  if (!Number.isFinite(value)) return nowForInput()
  const ms = value > 100000000000 ? value : value * 1000
  const date = new Date(ms)
  const offsetMs = date.getTimezoneOffset() * 60000
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16)
}

const parseMmdvmTime = (value) => {
  const text = String(value || '').trim()
  if (!text) return nowForInput()
  const today = new Date().toISOString().slice(0, 10)
  const timeMatch = text.match(/(\d{1,2}):(\d{2})(?::\d{2})?/)
  if (timeMatch && !/\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(text)) {
    return `${today}T${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`
  }
  const dateMatch = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2}).*?(\d{1,2}):(\d{2})/)
  if (dateMatch) {
    const [, year, month, day, hour, minute] = dateMatch
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${minute}`
  }
  return nowForInput()
}

const firstValue = (...values) => values.find((value) => value !== undefined && value !== null && String(value).trim() !== '') || ''

const extractDeviceFromComment = (comment) => {
  const text = String(comment || '').trim()
  if (!text) return ''
  const patterns = [
    /(?:设备|电台|机器|手台|车台|Rig|Radio|Device)[:：\s]+([^/，,;；]+)/i,
    /(?:使用|用)[:：\s]*([^/，,;；]*(?:DMR|D878|PDC|MD-|UV-|R7|G36|NX-|TH-|FT-|IC-|ID-)[^/，,;；]*)/i
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match?.[1]) return match[1].trim()
  }
  return ''
}

const sortedRecords = computed(() =>
  [...records.value].sort((a, b) => {
    const serialDifference = (normalizeRecordSerial(a.serial) || 0) - (normalizeRecordSerial(b.serial) || 0)
    if (serialDifference) return serialDifference
    return new Date(a.time).getTime() - new Date(b.time).getTime()
  })
)

const displayRecords = computed(() =>
  [...records.value].sort((a, b) => {
    const serialDifference = (normalizeRecordSerial(b.serial) || 0) - (normalizeRecordSerial(a.serial) || 0)
    if (serialDifference) return serialDifference
    const aTime = new Date(a.createdAt || a.time || 0).getTime()
    const bTime = new Date(b.createdAt || b.time || 0).getTime()
    return bTime - aTime
  })
)

const filteredRecords = computed(() => {
  const keyword = searchText.value.trim().toLowerCase()
  if (!keyword) return displayRecords.value
  return displayRecords.value.filter((record) =>
    [
      record.callsign,
      record.operatorName,
      record.qth,
      record.device,
      record.antenna,
      record.power,
      record.frequency,
      record.mode,
      record.signal,
      record.remarks
    ]
      .join(' ')
      .toLowerCase()
      .includes(keyword)
  )
})

const allFilteredSelected = computed(
  () =>
    filteredRecords.value.length > 0 &&
    filteredRecords.value.every((record) => selectedRecordIds.value.includes(record.id))
)

const stats = computed(() => {
  const qthSet = new Set(records.value.map((record) => record.qth).filter(Boolean))
  const totalPower = records.value.reduce((sum, record) => {
    const match = String(record.power || '').match(/\d+(\.\d+)?/)
    return sum + (match ? Number(match[0]) : 0)
  }, 0)
  const last = sortedRecords.value.at(-1)
  return {
    total: records.value.length,
    qthCount: qthSet.size,
    totalPower,
    lastTime: last ? formatDisplayTime(last.time) : '暂无'
  }
})

const duplicateCallsign = computed(() => {
  const callsign = buildRecordCallsign()
  const coreCallsign = getCoreCallsign(callsign)
  if (!coreCallsign) return false
  return records.value.some((record) => isSameCoreCallsign(record.callsign, coreCallsign) && record.id !== editingId.value)
})

const profileByCallsign = computed(() => {
  const map = new Map()
  profiles.value.forEach((profile) => {
    const normalized = normalizeProfile(profile)
    if (normalized.callsign) map.set(normalized.callsign, normalized)
  })
  sortedRecords.value.forEach((record) => {
    if (record.callsign) map.set(record.callsign, mergeProfileEntry(map.get(record.callsign), record))
  })
  return map
})

const profilesByCoreCallsign = computed(() => {
  const profilesByCoreCallsign = new Map()

  profileByCallsign.value.forEach((profile) => {
    const coreCallsign = getCoreCallsign(profile.callsign)
    if (!coreCallsign) return
    const matchingProfiles = profilesByCoreCallsign.get(coreCallsign) || []
    matchingProfiles.push(profile)
    profilesByCoreCallsign.set(coreCallsign, matchingProfiles)
  })

  return profilesByCoreCallsign
})

const currentProfile = computed(() => {
  const exactCallsign = buildRecordCallsign()
  const plainCallsign = normalizeCallsign(form.callsign)
  const coreCallsign = getCoreCallsign(exactCallsign || plainCallsign)
  const exactProfile =
    profileByCallsign.value.get(exactCallsign) ||
    profileByCallsign.value.get(plainCallsign)
  if (!coreCallsign) return exactProfile || null

  const matchingProfiles = profilesByCoreCallsign.value.get(coreCallsign) || []
  const orderedProfiles = [
    exactProfile,
    ...matchingProfiles.filter((profile) => profile.callsign !== exactProfile?.callsign)
  ].filter(Boolean)
  const mergedProfile = orderedProfiles.reduce(
    (merged, profile) => mergeProfileEntry(merged, profile, { preferIncoming: !merged }),
    null
  )
  return mergedProfile ? { ...mergedProfile, callsign: exactCallsign || plainCallsign || coreCallsign } : null
})

const previousCheckinCount = computed(() => {
  const callsign = buildRecordCallsign()
  if (!callsign) return 0
  return records.value.filter((record) => record.callsign === callsign && record.id !== editingId.value).length
})

const profileParticipationCount = computed(() => {
  const callsign = buildRecordCallsign()
  const coreCallsign = getCoreCallsign(callsign)
  if (!coreCallsign) return 0
  const currentSessionCount = records.value.filter((record) =>
    isSameCoreCallsign(record.callsign, coreCallsign)
  ).length
  return Math.max(Number(currentProfile.value?.checkinCount || 0), currentSessionCount)
})

const getSessionRecordCountForCallsign = (callsign, excludingId = '') => {
  const coreCallsign = getCoreCallsign(callsign)
  if (!coreCallsign) return 0
  return records.value.filter((record) =>
    record.id !== excludingId && isSameCoreCallsign(record.callsign, coreCallsign)
  ).length
}

const normalizeSerialStart = (value) => normalizeRecordSerial(value) || 1
const recordSerialStart = computed(() => normalizeSerialStart(activityConfig.serialStart))
const nextRecordSerial = computed(() =>
  getNextRecordSerial(records.value, activityConfig.nextSerial)
)
const displayedRecordedCount = computed(() =>
  Math.max(records.value.length, nextRecordSerial.value - 1)
)

const getDisplaySerial = (record) => {
  return normalizeRecordSerial(record.serial) || ''
}

const profileFields = ['qth', 'device', 'antenna', 'power', 'mode', 'signal']

const uniqueRecentValues = (values, limit = 12) => {
  const seen = new Set()
  const result = []
  values
    .filter(Boolean)
    .map((value) => String(value).trim())
    .filter(Boolean)
    .forEach((value) => {
      const key = toHalfWidth(value).toLowerCase().replace(/\s+/g, '')
      if (seen.has(key)) return
      seen.add(key)
      result.push(value)
    })
  return result.slice(0, limit)
}

const profileHistoryValues = (profile, key, limit = 12) => {
  const history = profile?.history?.[key]
  const values = Array.isArray(history) ? history : []
  return uniqueRecentValues([profile?.[key], ...values], limit)
}

const collectKnownValues = (key) =>
  [
    ...records.value.map((record) => record[key]),
    ...profiles.value.flatMap((profile) => [profile[key], ...(profile.history?.[key] || [])])
  ]
    .filter(Boolean)
    .map((value) => String(value).trim())
    .filter(Boolean)

const filterValuesByInput = (values, keyword, limit = 24) => {
  const normalizedKeyword = toHalfWidth(keyword).toLowerCase().replace(/\s+/g, '')
  const uniqueValues = uniqueRecentValues(values, values.length || limit)
  const filtered = normalizedKeyword
    ? uniqueValues.filter((value) =>
        toHalfWidth(value).toLowerCase().replace(/\s+/g, '').includes(normalizedKeyword)
      )
    : uniqueValues
  return filtered.slice(0, limit)
}

const collectKnownCallsigns = () =>
  [
    ...records.value.map((record) => record.callsign),
    ...profiles.value.map((profile) => profile.callsign)
  ]
    .map(normalizeCallsign)
    .map(getCoreCallsign)
    .filter(Boolean)

const callsignSuggestions = computed(() => {
  const keyword = toHalfWidth(form.callsign).toUpperCase().replace(/\s+/g, '')
  const knownCallsigns = collectKnownCallsigns()
  const uniqueCallsigns = uniqueRecentValues(knownCallsigns, knownCallsigns.length || 400)
  if (!keyword) return uniqueCallsigns.slice(0, 24)
  return uniqueCallsigns
    .filter((callsign) => callsign.includes(keyword))
    .sort((a, b) => {
      const aStarts = a.startsWith(keyword)
      const bStarts = b.startsWith(keyword)
      if (aStarts !== bStarts) return aStarts ? -1 : 1
      return a.localeCompare(b)
    })
    .slice(0, 24)
})

const knownValues = computed(() => {
  const valuesFor = (key) => uniqueRecentValues(collectKnownValues(key), 80).reverse()

  return {
    qth: valuesFor('qth'),
    device: valuesFor('device'),
    antenna: valuesFor('antenna'),
    mode: valuesFor('mode'),
    power: valuesFor('power'),
    signal: valuesFor('signal')
  }
})

const currentKnownValues = computed(() => {
  const profile = currentProfile.value
  return Object.fromEntries(
    profileFields.map((key) => {
      const profileValues = profileHistoryValues(profile, key, 16)
      return [key, profileValues]
    })
  )
})

const getSearchableKnownValues = (key, target = form) => {
  const currentValues = currentKnownValues.value[key] || []
  const globalValues = collectKnownValues(key)
  const keyword = target[key]
  const hasKeyword = Boolean(toHalfWidth(keyword).trim())
  const currentMatches = filterValuesByInput(currentValues, keyword, 24)
  const globalMatches = filterValuesByInput(globalValues, keyword, 120)
  if (buildRecordCallsign() && !hasKeyword) return currentMatches
  if (buildRecordCallsign()) return uniqueRecentValues([...currentMatches, ...globalMatches], 24)
  return globalMatches.slice(0, 24)
}

const autocompleteTarget = (targetName) => (targetName === 'edit' ? editDraft : form)
const autocompleteLabelId = (targetName, key) => `${targetName}-${key}-suggestions`
const isAutocompleteOpen = (targetName, key) =>
  autocompleteState.target === targetName && autocompleteState.key === key

const autocompleteOptions = (targetName, key) => {
  if (!isAutocompleteOpen(targetName, key)) return []
  const target = autocompleteTarget(targetName)
  const current = String(target[key] || '').trim()
  const keyword = key === 'antenna' && current === '原装' ? '' : current
  const searchableTarget = keyword === current ? target : { ...target, [key]: keyword }
  const builtInValues = key === 'mode'
    ? modeOptions
    : key === 'antenna'
      ? antennaOptions
      : []
  const matchingBuiltInValues = filterValuesByInput(builtInValues, keyword, 24)
  const values = builtInValues.length
    ? uniqueRecentValues(
        [...getSearchableKnownValues(key, searchableTarget), ...matchingBuiltInValues],
        24
      )
    : getSearchableKnownValues(key, searchableTarget)
  return values.filter((value) => value && value !== current).slice(0, 12)
}

const openAutocomplete = (targetName, key) => {
  window.clearTimeout(autocompleteState.closeTimer)
  if (autocompleteState.target !== targetName || autocompleteState.key !== key) {
    autocompleteState.activeIndex = -1
  }
  autocompleteState.target = targetName
  autocompleteState.key = key
}

const closeAutocomplete = () => {
  window.clearTimeout(autocompleteState.closeTimer)
  autocompleteState.target = ''
  autocompleteState.key = ''
  autocompleteState.activeIndex = -1
  autocompleteState.closeTimer = null
}

const closeAutocompleteSoon = () => {
  window.clearTimeout(autocompleteState.closeTimer)
  autocompleteState.closeTimer = window.setTimeout(closeAutocomplete, 120)
}

const chooseAutocompleteValue = (targetName, key, value) => {
  const target = autocompleteTarget(targetName)
  target[key] = value
  closeAutocomplete()
}

const handleAutocompleteKeydown = (event, targetName, key) => {
  const options = autocompleteOptions(targetName, key)
  if (!options.length && event.key !== 'Escape') return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    openAutocomplete(targetName, key)
    autocompleteState.activeIndex = (autocompleteState.activeIndex + 1) % options.length
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    openAutocomplete(targetName, key)
    autocompleteState.activeIndex = (autocompleteState.activeIndex - 1 + options.length) % options.length
  } else if (event.key === 'Enter' && autocompleteState.activeIndex >= 0) {
    event.preventDefault()
    chooseAutocompleteValue(targetName, key, options[autocompleteState.activeIndex])
  } else if (event.key === 'Escape') {
    closeAutocomplete()
  }
}

const recordStatusText = computed(() => {
  if (duplicateCallsign.value && profileParticipationCount.value) {
    return i18nText(`本次已记录 · 历史 x${profileParticipationCount.value}`, `Logged now · History x${profileParticipationCount.value}`)
  }
  if (duplicateCallsign.value) return i18nText('本次已记录', 'Logged now')
  if (profileParticipationCount.value) return i18nText(`历史 x${profileParticipationCount.value}`, `History x${profileParticipationCount.value}`)
  if (form.callsign && !currentProfile.value) return i18nText('首次参与', 'First check-in')
  return ''
})

const dmrDirectory = shallowRef({ status: 'loading', count: 0, matches: {} })
const dmrClient = (serverBasePath ? webDirectory : localDirectory)(result => {
  dmrDirectory.value = result.matches ? result : { ...dmrDirectory.value, status: result.status }
  if (dmrIds.value) syncControlTxFromTopCandidate()
})
const dmrIds = computed(() => monitorIds([...fmoCandidates.value, ...stagedFmoCandidates.value]).join(','))
const withDmrCallsign = row => resolveDmrCandidate(row, dmrDirectory.value.matches, profileByCallsign.value)
const dmrStatus = computed(() => ({
  ready: i18nText('浏览器已缓存', 'Cached in browser'),
  loading: i18nText('正在加载', 'Loading'),
  checking: i18nText('正在检查更新', 'Checking for updates'),
  current: i18nText('已更新', 'Up to date'),
  cached: i18nText('更新失败，使用本地缓存', 'Using cached data after update failure'),
  memory: i18nText('缓存写入失败，仅本次可用', 'Cache write failed, session only'),
  unavailable: i18nText('暂不可用', 'Unavailable')
})[dmrDirectory.value.status])

const rankedFmoCandidates = computed(() =>
  fmoCandidates.value.map(withDmrCallsign).sort((a, b) => {
    if (a.isSpeaking !== b.isSpeaking) return a.isSpeaking ? -1 : 1
    return new Date(b.time).getTime() - new Date(a.time).getTime()
  })
)
const isControlCandidate = (candidate) => {
  const controlCallsign = normalizeCallsign(activityConfig.controlCallsign)
  return Boolean(candidate?.callsign && controlCallsign && isSameCoreCallsign(candidate.callsign, controlCallsign))
}
const visibleRankedFmoCandidates = computed(() =>
  rankedFmoCandidates.value.filter((candidate) => !isControlCandidate(candidate))
)

const featuredFmoCandidates = computed(() => stagedFmoCandidates.value.map(withDmrCallsign))
const promotedFmoCandidates = computed(() => visibleRankedFmoCandidates.value.slice(0, 6))
const recentFmoCandidates = computed(() => visibleRankedFmoCandidates.value.slice(0, 20))
const currentMonitorSource = computed(
  () => monitorSourceByValue[fmoConfig.source] || monitorSourceByValue.fmo
)

const activeMonitorAddress = computed(() => {
  if (fmoConfig.source === 'bm') return String(fmoConfig.bmTalkgroup || '').trim()
  if (fmoConfig.source === 'mmdvm') return normalizeHost(fmoConfig.mmdvmHost)
  if (fmoConfig.source === 'hambox') return normalizeHost(fmoConfig.hamboxHost)
  if (currentMonitorSource.value.addressKind === 'network') {
    return String(fmoConfig.networkTarget || '').trim()
  }
  return normalizeHost(fmoConfig.host)
})

const isLocalWebOrigin = () => {
  const hostname = window.location.hostname.toLowerCase()
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname.endsWith('.local')
  )
}

const isPublicWebVersion = computed(
  () => window.location.protocol !== 'file:' && !isLocalWebOrigin() && serverBasePath === '/checkin'
)
const normalizeLocalProxyUrl = () =>
  String(fmoConfig.localProxyUrl || 'http://127.0.0.1:37174').trim().replace(/\/+$/g, '')

const isLocalProxyCapableSource = computed(() => ['fmo', 'mmdvm', 'hambox'].includes(fmoConfig.source))
const isLocalProxyAutoEnabled = computed(() => {
  if (!isLocalProxyCapableSource.value) return false
  if (isPublicWebVersion.value) return hasApprovedProfileAccess.value
  return Boolean(fmoConfig.localProxyEnabled)
})
const canUseLocalProxyForCurrentSource = computed(() =>
  Boolean(
    isLocalProxyAutoEnabled.value &&
      fmoConfig.localProxyUrl &&
      (!isPublicWebVersion.value || hasApprovedProfileAccess.value)
  )
)
const isLocalProfileTestMode = () =>
  window.location.protocol !== 'file:' &&
  (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
  !serverBasePath
const isLocalWebViewShell = () =>
  window.location.protocol !== 'file:' &&
  (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') &&
  window.location.port === '37175' &&
  !serverBasePath
const isReadOnlyBaseProfileMode = () => isLocalProfileTestMode()
const clientTelemetryApiPath = (path) => (isPublicWebVersion.value ? serverApiPath(path) : sharedProfileApiPath(path))
const getClientEdition = () => {
  if (isPublicWebVersion.value) return 'public-web'
  if (window.location.protocol === 'file:') return 'desktop'
  if (isLocalWebOrigin()) return 'local-web'
  return 'desktop-web'
}

const localProxyFetchOptions = () => ({
  preferBrowserBridge: canUseLocalProxyForCurrentSource.value && browserBridgeAvailable.value,
  preferLocalProxy: canUseLocalProxyForCurrentSource.value && !browserBridgeAvailable.value,
  localProxyUrl: normalizeLocalProxyUrl(),
  webSocketFactory:
    canUseLocalProxyForCurrentSource.value && browserBridgeAvailable.value
      ? (url) => new BrowserBridgeWebSocket(url)
      : null
})

const checkLocalProxy = async ({ force = false } = {}) => {
  if (isPublicWebVersion.value && !hasApprovedProfileAccess.value) {
    localProxyStatus.value = 'disabled'
    return false
  }
  if (!isLocalProxyAutoEnabled.value || !fmoConfig.localProxyUrl) {
    localProxyStatus.value = 'disabled'
    return false
  }
  const now = Date.now()
  if (!force && now - localProxyCheckedAt.value < 10000 && localProxyStatus.value === 'connected') {
    return true
  }
  localProxyStatus.value = 'checking'
  if (isPublicWebVersion.value) {
    browserBridgeAvailable.value = await detectBrowserBridge()
    if (browserBridgeAvailable.value) {
      localProxyStatus.value = 'connected'
      localProxyCheckedAt.value = Date.now()
      sendClientMetric('local-proxy-check', {
        status: 'connected',
        action: force ? 'manual-or-forced' : 'auto',
        proxyEnabled: true,
        bridge: 'browser-extension',
        silent: !force
      })
      return true
    }
  }
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), 1800)
  try {
    const response = await fetch(`${normalizeLocalProxyUrl()}/health`, {
      cache: 'no-store',
      signal: controller.signal
    })
    const data = await response.json().catch(() => ({}))
    const ok = response.ok && data?.ok
    localProxyStatus.value = ok ? 'connected' : 'disconnected'
    localProxyCheckedAt.value = Date.now()
    sendClientMetric('local-proxy-check', {
      status: localProxyStatus.value,
      action: force ? 'manual-or-forced' : 'auto',
      proxyEnabled: isLocalProxyAutoEnabled.value,
      silent: !force
    })
    return ok
  } catch {
    localProxyStatus.value = 'disconnected'
    localProxyCheckedAt.value = Date.now()
    sendClientMetric('local-proxy-check', {
      status: 'disconnected',
      action: force ? 'manual-or-forced' : 'auto',
      proxyEnabled: isLocalProxyAutoEnabled.value,
      silent: !force
    })
    return false
  } finally {
    window.clearTimeout(timer)
  }
}

const createAnonymousInstallId = () => {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID()
  return `ham-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
const getAnonymousInstallId = () => {
  const existing = localStorage.getItem(CLIENT_INSTALL_ID_KEY)
  if (existing) return existing
  const next = createAnonymousInstallId()
  localStorage.setItem(CLIENT_INSTALL_ID_KEY, next)
  return next
}
const getClientTelemetryContext = () => ({
  appVersion,
  build: import.meta.env.MODE || 'production',
  platform: navigator.userAgentData?.platform || navigator.platform || '',
  edition: getClientEdition(),
  language: language.value,
  installId: getAnonymousInstallId()
})
const sendClientMetric = (event, extra = {}) => {
  if (!clientTelemetryEnabled.value) return
  const payload = {
    event,
    client: getClientTelemetryContext(),
    activityId: currentActivityId.value || 'default',
    activityName: activityConfig.name || getDefaultActivityName(),
    controlCallsign: activityConfig.controlCallsign,
    profileCallsign: profileSyncConfig.registrationCallsign,
    recordCount: records.value.length,
    registered: hasApprovedProfileAccess.value,
    source: fmoConfig.source,
    durationSeconds: Math.max(0, Math.round((Date.now() - telemetrySessionStartedAt) / 1000)),
    ...extra
  }
  fetch(clientTelemetryApiPath('/api/client-events'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true
  }).catch(() => {})
}
const toggleClientTelemetry = () => {
  if (!clientTelemetryEnabled.value) {
    window.alert(t('anonymousTelemetryNotice'))
  }
  localStorage.setItem(CLIENT_TELEMETRY_KEY, clientTelemetryEnabled.value ? 'true' : 'false')
  if (clientTelemetryEnabled.value) {
    sendClientMetric('app-start')
    sendClientMetric('app-version-check')
  }
}
const publicElapsedMs = ref(0)
const publicTimeRemainingText = computed(() => {
  const remaining = Math.max(0, PUBLIC_WEB_LIMITS.durationMs - publicElapsedMs.value)
  const minutes = Math.floor(remaining / 60000)
  const seconds = Math.floor((remaining % 60000) / 1000)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
})
const hasProfileSyncRegistration = computed(
  () =>
    (Boolean(normalizeCallsign(profileSyncConfig.registrationCallsign)) &&
      String(profileSyncConfig.profileKey || '').trim().length >= 32)
)
const hasApprovedProfileAccess = computed(
  () =>
    Boolean(profileSyncConfig.enabled) &&
    Boolean(normalizeCallsign(profileSyncConfig.registrationCallsign)) &&
    String(profileSyncConfig.profileKey || '').trim().length >= 32
)
const profileSyncLabel = computed(() => (profileSyncConfig.enabled ? t('profileEnabled') : t('profileDisabled')))
const profileKeyPayload = () => ({
  app: 'HAM 台网点名主控台',
  type: 'shared-profile-access-key',
  version: 1,
  callsign: normalizeCallsign(profileSyncConfig.registrationCallsign),
  key: String(profileSyncConfig.profileKey || '').trim(),
  issuedAt: new Date().toISOString()
})
const publicWebExpired = computed(
  () => isPublicWebVersion.value && !hasApprovedProfileAccess.value && publicElapsedMs.value >= PUBLIC_WEB_LIMITS.durationMs
)
const publicWebLimitText = computed(() =>
  hasApprovedProfileAccess.value
    ? i18nText(
        '*已导入验证密钥：网络版已启用完整功能、共享同步和本地代理。网络版受服务器性能限制，强烈建议使用本地版。',
        '*Verification key imported: full web features, shared sync and local proxy are enabled. The web edition is limited by server performance; the local edition is strongly recommended.'
      )
    : language.value === 'en'
      ? `*Trial web version: BM DMR only, 1 activity, up to 80 records, 1 Excel download, 1 ADIF download, 75 minutes. Remaining ${publicTimeRemainingText.value}`
      : `*未注册网络版：仅 BM DMR、1 个活动、最多 80 条记录、Excel 与 ADIF 各下载 1 次、使用 75 分钟。剩余 ${publicTimeRemainingText.value}`
)
const needsBrowserBridgeSetup = computed(
  () =>
    isPublicWebVersion.value &&
    hasApprovedProfileAccess.value &&
    isLocalProxyCapableSource.value &&
    localProxyStatus.value !== 'connected'
)
const publicWebTopText = computed(() =>
  needsBrowserBridgeSetup.value ? t('browserBridgeSetupPrompt') : publicWebLimitText.value
)
const browserBridgeButtonTitle = computed(() =>
  localProxyStatus.value === 'connected' ? t('browserBridgeStatusReady') : t('browserBridgeOpenDownload')
)

const isPrivateLanAddress = (address) => {
  const host = normalizeHost(address).replace(/:\d+$/g, '').toLowerCase()
  if (!host) return false
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) return true
  const parts = host.split('.').map((part) => Number(part))
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false
  const [a, b] = parts
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  )
}

const publicNetworkWarning = computed(() => {
  if (!isPublicWebVersion.value) return ''
  if (currentMonitorSource.value.addressKind === 'placeholder') return ''
  if (['ysf', 'dstar'].includes(fmoConfig.source)) return ''
  if (canUseLocalProxyForCurrentSource.value) return ''
  if (isLocalProxyCapableSource.value && !hasApprovedProfileAccess.value) {
    return t('localProxyApprovalRequired')
  }
  if (fmoConfig.source !== 'bm' && !isBmBackedNetworkSource.value) return i18nText('当前监听源没有可用的 BM 在线桥接。', 'This source has no available BM online bridge.')
  return ''
})

const fmoAddressWarning = computed(() =>
  (['ysf', 'dstar'].includes(fmoConfig.source)
      ? i18nText(
        '通过网络获取公开 Dashboard 数据，延迟较大或非实时更新！建议使用本地版监听 MMDVM。',
        'Public Dashboard data fetched over the network may have significant latency or may not update in real time. Use the local edition with MMDVM monitoring.'
      )
    : '') ||
  publicNetworkWarning.value ||
  (fmoConfig.source === 'fmo' && activeMonitorAddress.value && !canUseLocalProxyForCurrentSource.value
    ? getAddressWarning(activeMonitorAddress.value, fmoConfig.protocol)
    : '')
)

const showNotice = (message, position = 'bottom') => {
  noticePosition.value = position
  notice.value = message
  window.clearTimeout(showNotice.timer)
  showNotice.timer = window.setTimeout(() => {
    notice.value = ''
    noticePosition.value = 'bottom'
  }, 2600)
}

const loadPublicSession = () => {
  if (!isPublicWebVersion.value) return
  const currentId = currentActivityId.value || 'default'
  try {
    const saved = JSON.parse(localStorage.getItem(PUBLIC_WEB_SESSION_KEY) || '{}')
    if (saved && Number(saved.startedAt) && Date.now() - Number(saved.startedAt) < PUBLIC_WEB_LIMITS.resetWindowMs) {
      publicSession.startedAt = Number(saved.startedAt)
      publicSession.activityId = saved.activityId || currentId
      publicSession.activityIds = Array.isArray(saved.activityIds) && saved.activityIds.length
        ? [...new Set(saved.activityIds.map((item) => String(item || '').trim()).filter(Boolean))]
        : [saved.activityId || currentId]
      publicSession.excelDownloads = Number(saved.excelDownloads ?? saved.downloads ?? 0)
      publicSession.adifDownloads = Number(saved.adifDownloads || 0)
    } else {
      publicSession.startedAt = Date.now()
      publicSession.activityId = currentId
      publicSession.activityIds = [currentId]
      publicSession.excelDownloads = 0
      publicSession.adifDownloads = 0
    }
  } catch {
    publicSession.startedAt = Date.now()
    publicSession.activityId = currentId
    publicSession.activityIds = [currentId]
    publicSession.excelDownloads = 0
    publicSession.adifDownloads = 0
  }
  if (!publicSession.activityIds.includes(currentId)) publicSession.activityIds.push(currentId)
  publicElapsedMs.value = Date.now() - publicSession.startedAt
  persistPublicSession()
}

const persistPublicSession = () => {
  if (!isPublicWebVersion.value) return
  localStorage.setItem(
    PUBLIC_WEB_SESSION_KEY,
    JSON.stringify({
      startedAt: publicSession.startedAt,
      activityId: publicSession.activityId,
      activityIds: publicSession.activityIds,
      excelDownloads: publicSession.excelDownloads,
      adifDownloads: publicSession.adifDownloads
    })
  )
}

const assertPublicWebAllowed = (action) => {
  if (!isPublicWebVersion.value) return true
  if (hasApprovedProfileAccess.value) return true
  publicElapsedMs.value = Date.now() - publicSession.startedAt
  if (publicWebExpired.value) {
    sendClientMetric('web-limit-block', { action, reason: 'duration', registered: false })
    showNotice(i18nText('未注册网络版使用时长已超过 75 分钟，请导入验证密钥继续使用。', 'Trial web time exceeded 75 minutes. Import a verification key to continue.'), 'top')
    desktopDownloadOpen.value = true
    return false
  }
  if (action === 'add-record' && records.value.length >= PUBLIC_WEB_LIMITS.maxRecords) {
    sendClientMetric('web-limit-block', { action, reason: 'record-count', registered: false })
    showNotice(i18nText('未注册网络版最多记录 80 个友台，请导入验证密钥继续使用。', 'Trial web version can log up to 80 stations. Import a verification key to continue.'), 'top')
    desktopDownloadOpen.value = true
    return false
  }
  if (action === 'save' && records.value.length > PUBLIC_WEB_LIMITS.maxRecords) {
    sendClientMetric('web-limit-block', { action, reason: 'record-count', registered: false })
    showNotice(i18nText('未注册网络版最多保存 80 条记录，请导入验证密钥继续使用。', 'Trial web version can save up to 80 records. Import a verification key to continue.'), 'top')
    desktopDownloadOpen.value = true
    return false
  }
  if (action === 'new-activity' && publicSession.activityIds.length >= PUBLIC_WEB_LIMITS.maxActivities) {
    sendClientMetric('web-limit-block', { action, reason: 'activity', registered: false })
    showNotice(i18nText('未注册网络版仅允许 1 个活动，请导入验证密钥继续使用。', 'Trial web version allows one activity. Import a verification key to continue.'), 'top')
    desktopDownloadOpen.value = true
    return false
  }
  if (action === 'download-excel' && publicSession.excelDownloads >= PUBLIC_WEB_LIMITS.maxExcelDownloads) {
    sendClientMetric('web-limit-block', { action, reason: 'excel-download', registered: false, format: 'excel' })
    showNotice(i18nText('未注册网络版仅允许下载 1 次 Excel，请导入验证密钥继续使用。', 'Trial web version allows one Excel download. Import a verification key to continue.'), 'top')
    desktopDownloadOpen.value = true
    return false
  }
  if (action === 'download-adif' && publicSession.adifDownloads >= PUBLIC_WEB_LIMITS.maxAdifDownloads) {
    sendClientMetric('web-limit-block', { action, reason: 'adif-download', registered: false, format: 'adif' })
    showNotice(i18nText('未注册网络版仅允许下载 1 次 ADIF，请导入验证密钥继续使用。', 'Trial web version allows one ADIF download. Import a verification key to continue.'), 'top')
    desktopDownloadOpen.value = true
    return false
  }
  return true
}

const markPublicActivityUsed = (activityId) => {
  if (!isPublicWebVersion.value) return
  const id = String(activityId || 'default').trim() || 'default'
  publicSession.activityId = id
  if (!publicSession.activityIds.includes(id)) publicSession.activityIds.push(id)
  persistPublicSession()
}

const markPublicDownloadUsed = (format) => {
  if (!isPublicWebVersion.value || hasApprovedProfileAccess.value) return
  if (format === 'adif') publicSession.adifDownloads += 1
  else publicSession.excelDownloads += 1
  persistPublicSession()
}

const resetForm = () => {
  Object.assign(form, emptyForm())
  editingId.value = null
}

const persist = () => {
  localStorage.setItem(scopedKey(STORAGE_KEY), JSON.stringify(records.value))
}

const persistProfiles = () => {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profiles.value))
}

const persistDirtyProfiles = () => {
  localStorage.setItem(PROFILE_DIRTY_KEY, JSON.stringify(dirtyProfileCallsigns.value))
}

const persistProfileSyncConfig = () => {
  localStorage.setItem(PROFILE_SYNC_CONFIG_KEY, JSON.stringify(profileSyncConfig))
}

const persistFmoConfig = () => {
  localStorage.setItem(FMO_CONFIG_KEY, JSON.stringify(fmoConfig))
}

const persistActivityConfig = () => {
  localStorage.setItem(scopedKey(ACTIVITY_CONFIG_KEY), JSON.stringify(activityConfig))
}

const deferredPersistTimers = new Map()
const scheduleDeferredPersist = (key, callback, delay = 140) => {
  window.clearTimeout(deferredPersistTimers.get(key))
  const timer = window.setTimeout(() => {
    deferredPersistTimers.delete(key)
    callback()
  }, delay)
  deferredPersistTimers.set(key, timer)
}

const loadRecords = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(scopedKey(STORAGE_KEY)) || '[]')
    records.value = Array.isArray(saved)
      ? assignMissingRecordSerials(saved, recordSerialStart.value)
      : []
  } catch {
    records.value = []
  }
}

const loadProfiles = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) || '[]')
    profiles.value = Array.isArray(saved) ? saved.map(normalizeProfile).filter((profile) => profile.callsign) : []
  } catch {
    profiles.value = []
  }
}

const loadDirtyProfiles = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_DIRTY_KEY) || '[]')
    dirtyProfileCallsigns.value = Array.isArray(saved)
      ? [...new Set(saved.map(normalizeCallsign).filter(Boolean))]
      : []
  } catch {
    dirtyProfileCallsigns.value = []
  }
}

const loadProfileSyncConfig = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_SYNC_CONFIG_KEY) || '{}')
    Object.assign(profileSyncConfig, {
      enabled: Boolean(
        saved.enabled &&
          saved.registrationCallsign &&
          saved.profileKey
      ),
      registrationCallsign: normalizeCallsign(saved.registrationCallsign || ''),
      cracCertificate: String(saved.cracCertificate || '').trim(),
      registrationQth: String(saved.registrationQth || '').trim(),
      registrationRepeater: String(saved.registrationRepeater || '').trim(),
      verificationCode: String(saved.verificationCode || '').trim(),
      profileKey: String(saved.profileKey || '').trim(),
      lastPulledAt: saved.lastPulledAt || '',
      lastPushedAt: saved.lastPushedAt || ''
    })
  } catch {
    Object.assign(profileSyncConfig, {
      enabled: false,
      registrationCallsign: '',
      cracCertificate: '',
      registrationQth: '',
      registrationRepeater: '',
      verificationCode: '',
      profileKey: '',
      lastPulledAt: '',
      lastPushedAt: ''
    })
  }
}

const loadFmoConfig = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(FMO_CONFIG_KEY) || '{}')
    const savedSource = isPublicWebVersion.value && !hasApprovedProfileAccess.value
      ? 'bm'
      : monitorSourceByValue[saved.source] ? saved.source : 'fmo'
    Object.assign(fmoConfig, {
      source: savedSource,
      host: saved.host || '',
      mmdvmHost: !saved.mmdvmHost || saved.mmdvmHost === LEGACY_DEFAULT_MMDVM_HOST ? DEFAULT_MMDVM_HOST : saved.mmdvmHost,
      mmdvmTimeslot: mmdvmTimeslotOptions.includes(saved.mmdvmTimeslot) ? saved.mmdvmTimeslot : 'all',
      hamboxHost: saved.hamboxHost || DEFAULT_HAMBOX_HOST,
      localProxyEnabled: Boolean(saved.localProxyEnabled),
      localProxyUrl: saved.localProxyUrl || 'http://127.0.0.1:37174',
      bmTalkgroup: saved.bmTalkgroup || '46001',
      networkTarget: saved.networkTarget || '',
      protocol: saved.protocol || getProtocolFromAddress(saved.host, 'ws'),
      fromCallsign: saved.fromCallsign || '',
      autoRefresh: initialAutoRefresh(savedSource, saved.autoRefresh)
    })
    previousMonitorSource.value = savedSource
  } catch {
    const fallbackSource = isPublicWebVersion.value && !hasApprovedProfileAccess.value ? 'bm' : 'fmo'
    Object.assign(fmoConfig, {
      source: fallbackSource,
      host: '',
      mmdvmHost: DEFAULT_MMDVM_HOST,
      mmdvmTimeslot: 'all',
      hamboxHost: DEFAULT_HAMBOX_HOST,
      localProxyEnabled: false,
      localProxyUrl: 'http://127.0.0.1:37174',
      bmTalkgroup: '46001',
      networkTarget: '',
      protocol: 'ws',
      fromCallsign: '',
      autoRefresh: false
    })
    previousMonitorSource.value = fallbackSource
  }
}

const loadActivityConfig = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(scopedKey(ACTIVITY_CONFIG_KEY)) || '{}')
    Object.assign(activityConfig, {
      name: saved.name || activityConfig.name,
      controlCallsign: saved.controlCallsign || '',
      controlQth: saved.controlQth || '',
      controlDevice: saved.controlDevice || '',
      controlAntenna: saved.controlAntenna || '',
      controlPower: saved.controlPower || '',
      serialStart: normalizeSerialStart(saved.serialStart),
      nextSerial: normalizeRecordSerial(saved.nextSerial)
    })
  } catch {
    /* keep defaults */
  }
}

const applyProfile = (profile, overwrite = false) => {
  if (!profile) return
  const fields = ['qth', 'device', 'antenna', 'power', 'mode', 'signal']
  fields.forEach((key) => {
    if (overwrite || !form[key]) form[key] = profile[key] || form[key]
  })
}

const isChineseAmateurCallsign = (value) =>
  /^B[A-Z]\d[A-Z]{2,3}$/.test(String(value || ''))

const isLikelyYsfRadioSuffix = (value) =>
  /^(?:FTM?\d{1,4}[A-Z]{0,2}|FT\d{1,4}[A-Z]{0,2}|\d{1,4}(?:D|DR|R)?|GPS|MOBILE|PORTABLE)$/.test(
    String(value || '')
  )

const stripYsfCustomSuffix = (value) => {
  const normalized = normalizeCallsign(value)
  const slashBase = normalized.split('/').filter(Boolean)[0] || ''
  if (slashBase !== normalized) return slashBase

  // YSF radios often append a model name without a separator:
  // BI4KNE3DR, BA4SME5DR, BI4JPQ400, BA1AAFTM400D.
  for (const callsignLength of [6, 5]) {
    const base = normalized.slice(0, callsignLength)
    const suffix = normalized.slice(callsignLength)
    if (isChineseAmateurCallsign(base) && suffix && isLikelyYsfRadioSuffix(suffix)) {
      return base
    }
  }
  return normalized
}

const candidateForStaging = (candidate) => {
  if (fmoConfig.source !== 'ysf' && candidate?.mode !== 'YSF') return candidate
  const baseCallsign = stripYsfCustomSuffix(candidate?.callsign)
  if (!baseCallsign || baseCallsign === candidate.callsign) return candidate
  return {
    ...candidate,
    callsign: baseCallsign,
    displayCallsign: candidate.displayCallsign || candidate.callsign
  }
}

const stageFmoCandidate = (candidate) => {
  if (!candidate?.callsign) return
  const original = fmoCandidates.value.find(row => row.id === candidate.id)
  const stagedCandidate = candidateForStaging(original || candidate)
  const resolvedCallsign = withDmrCallsign(stagedCandidate).callsign
  const stagedWithoutCurrent = stagedFmoCandidates.value.filter(
    (item) => item.id !== stagedCandidate.id && withDmrCallsign(item).callsign !== resolvedCallsign
  )
  stagedFmoCandidates.value = [...stagedWithoutCurrent, stagedCandidate].slice(-4)
  showNotice(i18nText(`已加入备选区 ${resolvedCallsign}`, `Queued ${resolvedCallsign}`))
}

const removeStagedFmoCandidate = (candidate) => {
  stagedFmoCandidates.value = stagedFmoCandidates.value.filter(
    (item) => item.id !== candidate.id && item.callsign !== candidate.callsign
  )
}

const clearStagedFmoCandidates = () => {
  stagedFmoCandidates.value = []
}

const chooseFmoCandidate = (candidate) => {
  if (!candidate?.callsign) return
  const selectedCallsign =
    candidate.mode === 'YSF' ? stripYsfCustomSuffix(candidate.callsign) : candidate.callsign
  const { prefix, callsign } = splitRecordCallsign(selectedCallsign)
  form.prefix = prefix
  form.callsign = callsign
  form.qth = ''
  form.device = ''
  form.antenna = '原装'
  form.power = 'L'
  form.mode = ''
  form.signal = '59'
  form.remarks = ''

  applyProfile(currentProfile.value, true)
  if (candidate.qth) form.qth = candidate.qth
  if (candidate.device) form.device = candidate.device
  if (candidate.antenna) form.antenna = candidate.antenna
  if (candidate.power) form.power = candidate.power
  if (candidate.mode) form.mode = candidate.mode
  if (candidate.signal) form.signal = candidate.signal
  const relayText = candidate.relayName
    ? i18nText(`中继 ${candidate.relayName}`, `Repeater ${candidate.relayName}`)
    : ''
  const firstTimeRemark =
    !profileParticipationCount.value && !currentProfile.value ? FIRST_TIME_REMARK : ''
  form.remarks = [
    firstTimeRemark ? i18nText(firstTimeRemark, 'First check-in') : '',
    candidateSourceLabel(candidate.sourceLabel),
    relayText,
    candidate.comment,
    candidate.locationSource === 'APRS 最近位置' ? 'APRS 最近位置' : ''
  ]
    .filter(Boolean)
    .join(' / ')
  showNotice(i18nText(`已选取 ${candidate.callsign}`, `Selected ${candidate.callsign}`))
}

const commitStagedFmoCandidate = (candidate) => {
  if (getSessionRecordCountForCallsign(candidate?.callsign)) {
    removeStagedFmoCandidate(candidate)
    showNotice(i18nText(`${candidate.callsign} 本次已记录，不再重复录入`, `${candidate.callsign} is already logged in this activity.`))
    return
  }
  chooseFmoCandidate(candidate)
  removeStagedFmoCandidate(candidate)
}

const pickKnownValue = (event, key, target = form) => {
  const value = event.target.value
  if (value) target[key] = value
  event.target.value = ''
}

const normalizeProfile = (profile) => {
  const callsign = normalizeCallsign(profile?.callsign || '')
  const history = Object.fromEntries(
    profileFields.map((key) => [key, profileHistoryValues(profile, key, 24)])
  )
  return {
    callsign,
    qth: profile?.qth || history.qth[0] || '',
    device: profile?.device || history.device[0] || '',
    antenna: profile?.antenna || history.antenna[0] || '',
    power: profile?.power || history.power[0] || '',
    mode: profile?.mode || history.mode[0] || '',
    signal: profile?.signal || history.signal[0] || '',
    remarks: profile?.remarks || '',
    checkinCount: Number(profile?.checkinCount || profile?.count || 0),
    lastCheckinAt: profile?.lastCheckinAt || profile?.time || '',
    updatedAt: profile?.updatedAt || new Date().toISOString(),
    history
  }
}

const mergeProfileEntry = (baseProfile, entry, { preferIncoming = true } = {}) => {
  const base = normalizeProfile(baseProfile || {})
  const callsign = normalizeCallsign(entry?.callsign || base.callsign || '')
  if (!callsign) return null
  const history = { ...base.history }
  profileFields.forEach((key) => {
    const incomingValues = [entry?.[key], ...(entry?.history?.[key] || [])]
    const baseValues = [base[key], ...(base.history?.[key] || [])]
    history[key] = uniqueRecentValues(
      preferIncoming ? [...incomingValues, ...baseValues] : [...baseValues, ...incomingValues],
      24
    )
  })
  const shouldCountCheckin = Boolean(entry?.time || entry?.lastCheckinAt) && !entry?.history
  return {
    ...base,
    callsign,
    qth: preferIncoming ? entry?.qth || base.qth || history.qth[0] || '' : base.qth || entry?.qth || history.qth[0] || '',
    device: preferIncoming ? entry?.device || base.device || history.device[0] || '' : base.device || entry?.device || history.device[0] || '',
    antenna: preferIncoming ? entry?.antenna || base.antenna || history.antenna[0] || '' : base.antenna || entry?.antenna || history.antenna[0] || '',
    power: preferIncoming ? entry?.power || base.power || history.power[0] || '' : base.power || entry?.power || history.power[0] || '',
    mode: preferIncoming ? entry?.mode || base.mode || history.mode[0] || '' : base.mode || entry?.mode || history.mode[0] || '',
    signal: preferIncoming ? entry?.signal || base.signal || history.signal[0] || '' : base.signal || entry?.signal || history.signal[0] || '',
    remarks: preferIncoming ? entry?.remarks || base.remarks || '' : base.remarks || entry?.remarks || '',
    checkinCount: Math.max(Number(base.checkinCount || 0), Number(entry?.checkinCount || 0)) + (shouldCountCheckin ? 1 : 0),
    lastCheckinAt: preferIncoming
      ? entry?.lastCheckinAt || entry?.time || base.lastCheckinAt || ''
      : base.lastCheckinAt || entry?.lastCheckinAt || entry?.time || '',
    updatedAt: new Date().toISOString(),
    history
  }
}

const updateProfile = (record, { markDirty = true } = {}) => {
  const callsign = normalizeCallsign(record.callsign || '')
  if (!callsign) return
  const profileMap = new Map(
    profiles.value
      .map(normalizeProfile)
      .filter((profile) => profile.callsign)
      .map((profile) => [profile.callsign, profile])
  )
  profileMap.set(callsign, mergeProfileEntry(profileMap.get(callsign), record))
  profiles.value = [...profileMap.values()]
  if (markDirty) {
    markProfileDirty([callsign])
    scheduleSharedProfileSync()
  }
}

const mergeProfiles = (nextProfiles, options = {}) => {
  const profileMap = new Map(
    profiles.value
      .map(normalizeProfile)
      .filter((profile) => profile.callsign)
      .map((profile) => [profile.callsign, profile])
  )
  nextProfiles.forEach((profile) => {
    const callsign = normalizeCallsign(profile.callsign || '')
    if (callsign) profileMap.set(callsign, mergeProfileEntry(profileMap.get(callsign), profile, options))
  })
  profiles.value = [...profileMap.values()]
}

const markProfileDirty = (callsigns) => {
  const next = new Set(dirtyProfileCallsigns.value)
  callsigns.map(normalizeCallsign).filter(Boolean).forEach((callsign) => next.add(callsign))
  dirtyProfileCallsigns.value = [...next]
  persistDirtyProfiles()
}

const clearDirtyProfiles = (callsigns) => {
  const removed = new Set(callsigns.map(normalizeCallsign).filter(Boolean))
  dirtyProfileCallsigns.value = dirtyProfileCallsigns.value.filter((callsign) => !removed.has(callsign))
  persistDirtyProfiles()
}

const sharedProfilePayload = (profile) => {
  const normalized = normalizeProfile(profile)
  const history = Object.fromEntries(
    profileFields.map((key) => [
      key,
      uniqueRecentValues([normalized[key], ...(normalized.history?.[key] || [])], 24)
    ])
  )
  return {
    callsign: normalized.callsign,
    qth: history.qth[0] || '',
    device: history.device[0] || '',
    antenna: history.antenna[0] || '',
    power: history.power[0] || '',
    mode: history.mode[0] || '',
    signal: history.signal[0] || '',
    checkinCount: Number(normalized.checkinCount || 0),
    lastCheckinAt: normalized.lastCheckinAt || '',
    updatedAt: normalized.updatedAt || new Date().toISOString(),
    history
  }
}

const getDirtyProfilesForSync = () => {
  const dirtySet = new Set(dirtyProfileCallsigns.value)
  return profiles.value
    .map(normalizeProfile)
    .filter((profile) => profile.callsign && dirtySet.has(profile.callsign))
    .map(sharedProfilePayload)
}

const encodeProfileHeader = (value) => encodeURIComponent(String(value || '').trim())

const sharedProfileAuthHeaders = () => {
  const profileKey = String(profileSyncConfig.profileKey || '').trim()
  if (profileKey) return { 'x-ham-profile-key': profileKey }
  return {
    'x-ham-callsign': normalizeCallsign(profileSyncConfig.registrationCallsign),
    'x-ham-crac-certificate': String(profileSyncConfig.cracCertificate || '').trim(),
    'x-ham-registration-qth': encodeProfileHeader(profileSyncConfig.registrationQth),
    'x-ham-registration-repeater': encodeProfileHeader(profileSyncConfig.registrationRepeater),
    'x-ham-profile-code': String(profileSyncConfig.verificationCode || '').trim()
  }
}

const applyProfileKeyPayload = (payload) => {
  const callsign = normalizeCallsign(payload?.callsign || payload?.registrationCallsign || '')
  const profileKey = String(payload?.key || payload?.profileKey || '').trim()
  const cracCertificate = String(payload?.cracCertificate || payload?.certificate || '').trim()
  const qth = String(payload?.qth || payload?.registrationQth || '').trim()
  const repeater = String(payload?.repeater || payload?.registrationRepeater || '').trim()
  const verificationCode = String(payload?.verificationCode || payload?.code || '').trim()
  if (!callsign || !profileKey) {
    throw new Error(i18nText('密钥文件内容不完整', 'The key file is incomplete.'))
  }
  Object.assign(profileSyncConfig, {
    enabled: true,
    registrationCallsign: callsign,
    cracCertificate,
    registrationQth: qth,
    registrationRepeater: repeater,
    verificationCode: '',
    profileKey
  })
  persistProfileSyncConfig()
}

const exportProfileKey = async () => {
  if (!String(profileSyncConfig.profileKey || '').trim()) {
    showNotice(i18nText('请先导入作者发放的验证密钥', 'Import the verification key from the author first.'))
    return
  }
  const payload = profileKeyPayload()
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8'
  })
  const result = await downloadBlob(blob, `HAM-callsign-db-key-${payload.callsign || 'CALLSIGN'}.json`)
  showNotice(result?.path ? i18nText(`验证密钥已保存：${result.path}`, `Verification key saved: ${result.path}`) : i18nText('验证密钥已导出，请妥善保存', 'Verification key exported. Keep it safe.'))
}

const importProfileKey = async (event) => {
  const file = event.target.files?.[0]
  if (!file) return
  try {
    const payload = JSON.parse(await file.text())
    applyProfileKeyPayload(payload)
    profileRegistrationOpen.value = false
    profileSyncStatus.value = i18nText('已启用呼号数据库', 'Callsign DB enabled')
    showNotice(i18nText('验证密钥已导入', 'Verification key imported.'))
    await syncSharedProfiles({ silent: false })
  } catch (error) {
    profileSyncStatus.value = i18nText('验证密钥导入失败', 'Failed to import verification key')
    showNotice(error?.message || i18nText('验证密钥导入失败', 'Failed to import verification key'))
  } finally {
    event.target.value = ''
  }
}

const requestProfileRegistration = async () => {
  const callsign = normalizeCallsign(profileSyncConfig.registrationCallsign || activityConfig.controlCallsign)
  const cracCertificate = String(profileSyncConfig.cracCertificate || '').trim()
  const qth = String(profileSyncConfig.registrationQth || '').trim()
  const repeater = String(profileSyncConfig.registrationRepeater || '').trim()
  if (!callsign || cracCertificate.length < 4 || qth.length < 2 || repeater.length < 2) {
    profileRegistrationOpen.value = true
    profileSyncStatus.value = i18nText('请完整填写注册资料', 'Please complete the registration form.')
    return
  }
  profileSyncConfig.registrationCallsign = callsign
  profileSyncBusy.value = true
  profileSyncStatus.value = i18nText('提交审核中', 'Submitting for review')
  try {
    const response = await fetch(sharedProfileApiPath('/api/profiles/register'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        callsign,
        cracCertificate,
        qth,
        repeater
      })
    })
    const data = await response.json()
    if (!response.ok || !data?.ok) throw new Error(data?.error || i18nText('注册申请提交失败', 'Registration submission failed.'))
    profileSyncStatus.value = data.status === 'approved'
      ? i18nText('已审核，请导入验证密钥后同步', 'Approved. Import the verification key, then sync.')
      : i18nText('已提交，等待作者审核', 'Submitted. Waiting for author review.')
    showNotice(profileSyncStatus.value)
  } catch (error) {
    profileSyncStatus.value = i18nText('注册申请提交失败', 'Registration submission failed.')
    showNotice(error?.message || i18nText('注册申请提交失败', 'Registration submission failed.'))
  } finally {
    profileSyncBusy.value = false
  }
}

const ensureProfileSyncAuthorized = () => {
  if (isReadOnlyBaseProfileMode()) return true
  if (hasProfileSyncRegistration.value) return true
  profileSyncConfig.enabled = false
  profileSyncStatus.value = i18nText('呼号数据库需导入验证密钥', 'Callsign DB requires a verification key.')
  authorQrTitle.value = i18nText('注册共享呼号资料库', 'Register Shared Callsign DB')
  authorQrHint.value = i18nText('请使用微信扫码', 'Scan with WeChat')
  authorQrOpen.value = true
  return false
}

const pullLocalBaseProfilesForTesting = async ({ silent = false } = {}) => {
  if (!profileSyncConfig.enabled) return null
  const response = await fetch('./data/profiles/base-profiles.json', { cache: 'no-store' })
  if (!response.ok) throw new Error(i18nText(`本地基础库加载失败：HTTP ${response.status}`, `Local base library failed: HTTP ${response.status}`))
  const data = await response.json()
  const baseProfiles = Array.isArray(data.profiles) ? data.profiles : []
  if (baseProfiles.length) mergeProfiles(baseProfiles, { preferIncoming: false })
  profileSyncConfig.lastPulledAt = new Date().toISOString()
  profileSyncStatus.value = i18nText(`本地测试基础库 ${baseProfiles.length} 条`, `Local test library: ${baseProfiles.length} profiles`)
  persistProfileSyncConfig()
  if (!silent) showNotice(i18nText(`本地基础库已启用 ${baseProfiles.length} 条`, `Local base library enabled: ${baseProfiles.length} profiles`))
  return {
    ok: true,
    count: baseProfiles.length,
    baseCount: baseProfiles.length,
    sharedCount: 0,
    profiles: baseProfiles
  }
}

const pullSharedProfiles = async ({ silent = false } = {}) => {
  if (!profileSyncConfig.enabled) return null
  if (isReadOnlyBaseProfileMode()) return pullLocalBaseProfilesForTesting({ silent })
  if (!ensureProfileSyncAuthorized()) return null
  const response = await fetch(sharedProfileApiPath('/api/profiles/pull'), {
    cache: 'no-store',
    headers: sharedProfileAuthHeaders()
  })
  const data = await response.json()
  if (!response.ok || !data?.ok) throw new Error(data?.error || i18nText(`共享库拉取失败：HTTP ${response.status}`, `Shared library pull failed: HTTP ${response.status}`))
  const sharedProfiles = Array.isArray(data.profiles) ? data.profiles : []
  if (sharedProfiles.length) mergeProfiles(sharedProfiles, { preferIncoming: false })
  profileSyncConfig.lastPulledAt = new Date().toISOString()
  persistProfileSyncConfig()
  if (!silent) showNotice(i18nText(`呼号数据库已同步 ${sharedProfiles.length} 条`, `Callsign DB synced: ${sharedProfiles.length} profiles`))
  return data
}

const pushSharedProfiles = async () => {
  if (!profileSyncConfig.enabled) return null
  if (isReadOnlyBaseProfileMode()) return null
  if (!ensureProfileSyncAuthorized()) return null
  const dirtyProfiles = getDirtyProfilesForSync()
  if (!dirtyProfiles.length) return null
  const response = await fetch(sharedProfileApiPath('/api/profiles/push'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...sharedProfileAuthHeaders() },
    body: JSON.stringify({
      profiles: dirtyProfiles,
      client: {
        url: window.location.href,
        userAgent: navigator.userAgent,
        pushedAt: new Date().toISOString()
      }
    })
  })
  const data = await response.json()
  if (!response.ok || !data?.ok) throw new Error(data?.error || i18nText(`共享库回馈失败：HTTP ${response.status}`, `Shared library push failed: HTTP ${response.status}`))
  clearDirtyProfiles(Array.isArray(data.callsigns) ? data.callsigns : dirtyProfiles.map((profile) => profile.callsign))
  profileSyncConfig.lastPushedAt = new Date().toISOString()
  persistProfileSyncConfig()
  return data
}

const syncSharedProfiles = async ({ silent = false } = {}) => {
  if (!profileSyncConfig.enabled || profileSyncBusy.value) return
  if (!ensureProfileSyncAuthorized()) return
  profileSyncBusy.value = true
  profileSyncStatus.value = silent ? profileSyncStatus.value : i18nText('同步中', 'Syncing')
  try {
    const pushed = await pushSharedProfiles()
    const pulled = await pullSharedProfiles({ silent: true })
    const pushedCount = pushed?.merged || 0
    const pulledCount = pulled?.count || 0
    profileSyncStatus.value = i18nText(`共享 ${pulledCount} 条，新增 ${pushedCount} 条`, `Shared ${pulledCount}, added ${pushedCount}`)
    if (!silent) showNotice(i18nText('呼号数据库已同步', 'Callsign DB synced.'))
  } catch (error) {
    profileSyncStatus.value = i18nText('共享库同步失败', 'Shared library sync failed')
    if (!silent) showNotice(error?.message || i18nText('共享库同步失败', 'Shared library sync failed'))
  } finally {
    profileSyncBusy.value = false
  }
}

const scheduleSharedProfileSync = () => {
  if (!profileSyncConfig.enabled) return
  window.clearTimeout(profileSyncDebounceTimer.value)
  profileSyncDebounceTimer.value = window.setTimeout(() => {
    syncSharedProfiles({ silent: true })
  }, 1800)
}

const toggleProfileSync = () => {
  persistProfileSyncConfig()
  sendClientMetric('sync-toggle', { enabled: profileSyncConfig.enabled })
  if (profileSyncConfig.enabled) {
    if (!ensureProfileSyncAuthorized()) {
      persistProfileSyncConfig()
      sendClientMetric('sync-toggle', { enabled: false })
      return
    }
    checkLocalProxy({ force: true })
    syncSharedProfiles({ silent: false })
  }
}

const enableLocalBaseProfilesForTesting = () => {
  if (!isReadOnlyBaseProfileMode()) return
  profileSyncConfig.enabled = true
  profileSyncStatus.value = i18nText('本地测试基础库加载中', 'Loading local test library')
  persistProfileSyncConfig()
  pullLocalBaseProfilesForTesting({ silent: true }).catch((error) => {
    console.error(error)
    profileSyncStatus.value = i18nText('本地测试基础库加载失败', 'Failed to load local test library')
  })
}

const getProfileStatsSnapshot = () => {
  const normalizedProfiles = profiles.value.map(normalizeProfile).filter((profile) => profile.callsign)
  const callsigns = new Set()
  const qths = new Set()
  const devices = new Set()
  let historyEntries = 0

  normalizedProfiles.forEach((profile) => {
    callsigns.add(profile.callsign)
    profileFields.forEach((key) => {
      const values = uniqueRecentValues([profile[key], ...(profile.history?.[key] || [])], 100)
      historyEntries += values.length
      if (key === 'qth') values.forEach((value) => qths.add(value))
      if (key === 'device') values.forEach((value) => devices.add(value))
    })
  })

  return {
    entries: historyEntries,
    callsigns: callsigns.size,
    qths: qths.size,
    devices: devices.size,
    capturedAt: new Date().toISOString()
  }
}

const stopControlTxSpeaking = (time = nowForInput()) => {
  window.clearTimeout(controlTxClearTimer.value)
  lastTopControlCandidateKey.value = ''
  if (!controlTxInfo.value) return
  controlTxInfo.value = {
    ...controlTxInfo.value,
    isSpeaking: false,
    time
  }
}

const getCandidateActivityKey = (candidate) =>
  [
    getCoreCallsign(candidate?.callsign || ''),
    candidate?.time || '',
    candidate?.durationSeconds ?? '',
    candidate?.liveStartedAt ?? '',
    candidate?.sourceLabel || '',
    candidate?.raw?.Event || candidate?.raw?.event || '',
    candidate?.raw?.status || '',
    candidate?.raw?.duration || ''
  ].join('|')

const scheduleControlTxStaleStop = (candidate, activityKey) => {
  window.clearTimeout(controlTxClearTimer.value)
  if (fmoConfig.source === 'fmo' || !candidate?.isSpeaking) return
  const timeoutMs = CONTROL_TX_STALE_MS[fmoConfig.source] || CONTROL_TX_STALE_MS.default
  controlTxClearTimer.value = window.setTimeout(() => {
    const stillSameTop = lastTopControlCandidateKey.value === activityKey
    const stillSameControl = isSameCoreCallsign(controlTxInfo.value?.callsign, activityConfig.controlCallsign)
    if (stillSameTop && stillSameControl) stopControlTxSpeaking()
  }, timeoutMs)
}

const getCandidateTimeMs = (candidate) => {
  const value = String(candidate?.time || '').trim()
  if (!value) return 0
  const date = value.includes('T') ? new Date(value) : new Date(value.replace(' ', 'T'))
  const timestamp = date.getTime()
  return Number.isFinite(timestamp) ? timestamp : 0
}

const updateControlTxInfo = (candidate) => {
  const controlCallsign = normalizeCallsign(activityConfig.controlCallsign)
  const isHost = !!(candidate?.isHost || candidate?.raw?.isHost)
  const isControlCallsign = controlCallsign && isSameCoreCallsign(candidate?.callsign, controlCallsign)
  if (!candidate?.callsign || (!isHost && !isControlCallsign)) return
  window.clearTimeout(controlTxClearTimer.value)
  controlTxInfo.value = {
    callsign: candidate.callsign,
    time: candidate.time || nowForInput(),
    source: candidate.sourceLabel || fmoConfig.source.toUpperCase(),
    relayName: candidate.relayName || currentRelayName.value,
    mode: candidate.mode || '',
    qth: candidate.qth || candidate.grid || '',
    isSpeaking: !!candidate.isSpeaking
  }
}

const syncControlTxFromTopCandidate = () => {
  const latestCandidate = rankedFmoCandidates.value[0]
  let topCandidate = rankedFmoCandidates.value.find(isControlCandidate)
  const controlCallsign = normalizeCallsign(activityConfig.controlCallsign)
  if (fmoConfig.source === 'mmdvm') {
    const latestIsControl = latestCandidate?.callsign && controlCallsign && isSameCoreCallsign(latestCandidate.callsign, controlCallsign)
    const latestTimeMs = getCandidateTimeMs(latestCandidate)
    const latestIsFresh = latestTimeMs && Date.now() - latestTimeMs <= MMDVM_CONTROL_TX_MAX_AGE_MS
    if (!latestIsControl || !latestIsFresh) {
      stopControlTxSpeaking()
      return
    }
    topCandidate = latestCandidate
  }
  if (!topCandidate?.callsign || !controlCallsign || !isSameCoreCallsign(topCandidate.callsign, controlCallsign)) {
    stopControlTxSpeaking()
    return
  }

  const eventName = String(topCandidate?.raw?.Event || topCandidate?.raw?.event || '').toLowerCase()
  const isStopEvent = /stop|end|term|timeout/.test(eventName)
  const isStartupHistory = topCandidate.sourceLabel === 'BM最近通联'
  const hasExplicitEnd = !!(topCandidate.endTime || topCandidate.raw?.endTime)
  const activityKey = getCandidateActivityKey(topCandidate)
  let isSpeaking = !isStopEvent && !isStartupHistory && !hasExplicitEnd
  if (fmoConfig.source === 'bm') {
    isSpeaking = topCandidate.raw?.Event === 'Session-Start'
  } else if (fmoConfig.source === 'hambox') {
    isSpeaking = !!topCandidate.isSpeaking
  } else if (fmoConfig.source === 'mmdvm') {
    if (lastMmdvmControlActivityKey.value === activityKey) return
    lastMmdvmControlActivityKey.value = activityKey
    isSpeaking = true
  } else if (fmoConfig.source === 'fmo') {
    const isRealtimeSource = /实时|正在/.test(String(topCandidate.sourceLabel || ''))
    isSpeaking = isSpeaking && (!!topCandidate.isSpeaking || isRealtimeSource || !!topCandidate.isHost)
  }

  lastTopControlCandidateKey.value = activityKey
  const nextControlTx = { ...topCandidate, isSpeaking }
  updateControlTxInfo(nextControlTx)
  scheduleControlTxStaleStop(nextControlTx, activityKey)
}

const upsertFmoCandidate = (candidate) => {
  if (!candidate.callsign) return
  fmoCandidates.value = [
    candidate,
    ...fmoCandidates.value.filter((item) => item.callsign !== candidate.callsign)
  ].slice(0, 20)
  syncControlTxFromTopCandidate()
  resolveCandidateGrid(candidate)
}

const mergeFmoLogCandidates = (logCandidates) => {
  fmoLogCandidates.value = logCandidates.filter(Boolean).slice(0, 20)
  rebuildFmoCandidatesFromDashboardModel()
}

const findMatchingFmoLog = (speakingRecord) => {
  const speakingTime = Math.floor((speakingRecord.startTime || 0) / 1000)
  return fmoLogCandidates.value.find((record) => {
    if (record.callsign !== speakingRecord.callsign) return false
    const recordTime = Math.floor(new Date(record.time || 0).getTime() / 1000)
    return speakingTime && recordTime && Math.abs(recordTime - speakingTime) < 90
  })
}

const rebuildFmoCandidatesFromDashboardModel = () => {
  const oneHourAgo = Date.now() - 60 * 60 * 1000
  const liveRows = fmoSpeakingHistory.value
    .filter((item) => item.callsign && (item.endTime || item.startTime) > oneHourAgo)
    .map((item) => {
      const matchedLog = findMatchingFmoLog(item)
      const startedAt = item.startTime || Date.now()
      const timestamp = Math.floor(startedAt / 1000)
      const qth = matchedLog?.qth || (isMaidenheadGrid(item.grid) ? '' : item.qth || '')
      const grid = item.grid || matchedLog?.grid || ''
      return {
        ...(matchedLog || {}),
        id: `fmo-live-${item.callsign}-${startedAt}`,
        callsign: item.callsign,
        displayCallsign: item.displayCallsign || matchedLog?.displayCallsign || item.callsign,
        time: formatTimestamp(timestamp),
        durationSeconds: Math.max(
          1,
          Math.floor(((item.endTime || Date.now()) - startedAt) / 1000)
        ),
        liveStartedAt: startedAt,
        qth,
        grid,
        device: matchedLog?.device || '',
        power: matchedLog?.power || '',
        mode: item.detectedMode || matchedLog?.mode || 'FMO',
        comment: item.endTime ? matchedLog?.comment || '最近发言' : '正在发言',
        relayName: item.serverName || matchedLog?.relayName || currentRelayName.value,
        sourceLabel: item.endTime ? '最近发言' : '正在通联',
        isSpeaking: !item.endTime,
        isHost: !!item.isHost,
        raw: item
      }
    })

  const combined = [...liveRows, ...fmoLogCandidates.value]
    .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())

  const seen = new Set()
  const deduped = []
  for (const item of combined) {
    if (!item.callsign || seen.has(item.callsign)) continue
    seen.add(item.callsign)
    deduped.push(item)
    if (deduped.length >= 20) break
  }

  fmoCandidates.value = deduped
  syncControlTxFromTopCandidate()
  fmoCandidates.value.forEach(resolveCandidateGrid)
}

const resolveCandidateGrid = async (candidate) => {
  try {
    const location = await resolveStationLocation(candidate, { isGrid: isMaidenheadGrid, gridAddress: gridToAddressText })
    if (!location?.qth) return
    fmoCandidates.value = fmoCandidates.value.map((item) =>
      item.id === candidate.id ? { ...item, ...location } : item
    )
    stagedFmoCandidates.value = stagedFmoCandidates.value.map((item) => item.id === candidate.id ? { ...item, ...location } : item)
  } catch (error) {
    console.warn('位置查询暂不可用')
  }
}

const normalizeFmoQso = (item, sourceLabel = '最近通联') => {
  const callsign = canonicalizeMonitoredCallsign(item.toCallsign || item.callsign || item.fromCallsign || '')
  if (!callsign) return null
  const profile = profileByCallsign.value.get(callsign)
  const comment = firstValue(item.toComment, item.comment, item.app_fmo_comment_utf8, item.remark)
  const grid = firstValue(item.toGrid, item.grid, item.gridsquare)
  const mode = inferMonitoredMode(item.toCallsign || item.callsign || item.fromCallsign) || item.mode || item.app_fmo_mode || 'FMO'
  const rawQth = firstValue(
    item.qth,
    item.toQth,
    item.address,
    item.location,
    item.toAddress,
    item.city,
    item.province,
    profile?.qth,
    grid
  )
  const qth = isMaidenheadGrid(rawQth) ? '' : rawQth
  const device = firstValue(
    item.device,
    item.rig,
    item.radio,
    item.equipment,
    item.terminal,
    item.userDevice,
    item.stationDevice,
    extractDeviceFromComment(comment),
    profile?.device
  )
  return {
    id: `${sourceLabel}-${item.logId || item.timestamp || Date.now()}-${callsign}`,
    callsign,
    displayCallsign: toHalfWidth(item.toCallsign || item.callsign || item.fromCallsign || '').trim().toUpperCase(),
    time: formatTimestamp(item.timestamp || item.startTime),
    durationSeconds: Number(firstValue(item.duration, item.durationSeconds, item.talkingSeconds, item.elapsedSeconds, item.endTime && item.startTime ? Math.max(0, (Number(item.endTime) - Number(item.startTime)) / 1000) : '')) || 0,
    liveStartedAt: item.liveStartedAt || 0,
    qth,
    grid,
    device,
    power: firstValue(item.power, item.txPower, profile?.power),
    mode,
    comment,
    relayName: firstValue(item.relayName, item.serverName, item.stationName),
    sourceLabel,
    isSpeaking: sourceLabel === '正在通联',
    raw: item
  }
}

const normalizeMmdvmQso = (item, index, targetName = '') => {
  const callsign = canonicalizeMonitoredCallsign(item.callsign || '')
  if (!callsign) return null
  const profile = profileByCallsign.value.get(callsign)
  const timeslot = normalizeMmdvmTimeslot(item.timeslot)
  return {
    id: `mmdvm-${item.timeText || index}-${callsign}`,
    callsign,
    time: parseMmdvmTime(item.timeText),
    durationSeconds: Number(String(item.duration || '').match(/\d+/)?.[0] || 0),
    liveStartedAt: 0,
    qth: profile?.qth || '',
    grid: '',
    device: profile?.device || '',
    power: profile?.power || '',
    mode: item.mode || profile?.mode || 'MMDVM',
    comment: item.target || targetName || item.rawText || '',
    relayName: targetName,
    sourceLabel: timeslot ? `MMDVM ${timeslot}` : 'MMDVM',
    isSpeaking: false,
    timeslot,
    raw: item
  }
}

const normalizeMmdvmTimeslot = (value) => {
  const text = String(value || '').toUpperCase().replace(/\s+/g, '')
  if (!text) return ''
  if (/TS?1|SLOT1|时隙1/.test(text)) return 'TS1'
  if (/TS?2|SLOT2|时隙2/.test(text)) return 'TS2'
  if (text === '1') return 'TS1'
  if (text === '2') return 'TS2'
  return ''
}

const normalizeHamboxQso = (item, index, targetName = '') => {
  const callsign = canonicalizeMonitoredCallsign(item.from || item.srcCall || '')
  if (!callsign) return null
  const profile = profileByCallsign.value.get(callsign)
  const rawQth = [item.country, item.state, item.city].filter(Boolean).join(' ')
  const qth = localizeBmQth(rawQth, callsign) || profile?.qth || ''
  const target = [item.to || item.dstCall, item.via, item.via2].filter(Boolean).join('/')
  const status = String(item.status || '').toLowerCase()
  const timestamp = Number(item.timestamp || 0)
  return {
    id: `hambox-${timestamp || index}-${callsign}-${item.type || ''}`,
    callsign,
    time: formatTimestamp(timestamp || Date.now()),
    durationSeconds: Number(item.duration || 0) || 0,
    liveStartedAt: status === 'transmitting' ? timestamp || Date.now() : 0,
    qth,
    grid: '',
    device: profile?.device || '',
    power: profile?.power || '',
    mode: item.mode || profile?.mode || 'HAMBOX',
    comment: [target, item.name, item.type].filter(Boolean).join(' / '),
    relayName: targetName || target,
    sourceLabel: status === 'transmitting' ? 'HAMBOX 实时' : 'HAMBOX',
    isSpeaking: status === 'transmitting',
    raw: item
  }
}

const normalizeYsfQso = (item, index, targetName = '') => {
  const callsign = canonicalizeMonitoredCallsign(item.callsign || '')
  if (!callsign) return null
  const profile = profileByCallsign.value.get(callsign)
  return {
    id: `ysf-${item.timeText || index}-${callsign}-${item.stream || ''}`,
    callsign,
    time: parseMmdvmTime(item.timeText),
    durationSeconds: 0,
    liveStartedAt: /tx|transmit|active/i.test(item.status || '') ? Date.now() : 0,
    qth: profile?.qth || '',
    grid: '',
    device: item.radio || profile?.device || '',
    power: profile?.power || '',
    mode: 'YSF',
    comment: [item.gateway, item.target, item.stream ? `Stream ${item.stream}` : ''].filter(Boolean).join(' / '),
    relayName: targetName,
    sourceLabel: 'YSF Dashboard',
    isSpeaking: /tx|transmit|active/i.test(item.status || ''),
    raw: item
  }
}

const normalizeDstarQso = (item, index, targetName = '') => {
  const callsign = canonicalizeMonitoredCallsign(item.callsign || '')
  if (!callsign) return null
  const profile = profileByCallsign.value.get(callsign)
  return {
    id: `dstar-${item.timeText || index}-${callsign}-${item.module || ''}`,
    callsign,
    time: parseMmdvmTime(item.timeText),
    durationSeconds: 0,
    liveStartedAt: item.isSpeaking ? Date.now() : 0,
    qth: profile?.qth || '',
    grid: '',
    device: item.suffix || profile?.device || '',
    power: profile?.power || '',
    mode: 'D-STAR',
    comment: [item.via, item.module ? `Module ${item.module}` : ''].filter(Boolean).join(' / '),
    relayName: targetName,
    sourceLabel: 'D-Star Dashboard',
    isSpeaking: Boolean(item.isSpeaking),
    raw: item
  }
}

const normalizeBmQso = (item, index, targetName = '') => {
  const callsign =
    canonicalizeMonitoredCallsign(
      item.SourceCall ||
        item.sourceCall ||
        item.SourceCallsign ||
        item.sourceCallsign ||
        item.Callsign ||
        item.callsign ||
        ''
    ) ||
    extractCallsignFromText(item.SourceName || item.sourceName || item.Name || item.name || '') ||
    canonicalizeMonitoredCallsign(item.SourceID || item.sourceId || '')
  if (!callsign) return null
  const profile = profileByCallsign.value.get(callsign)
  const start = Number(item.Start || item.start || 0)
  const stop = Number(item.Stop || item.stop || 0)
  const sessionId = item.SessionID || `${item.SourceID || callsign}-${item.DestinationID || ''}-${start || index}`
  return {
    id: `bm-${sessionId}`,
    callsign,
    bmSessionId: sessionId,
    sourceId: item.SourceID || item.sourceId || '',
    time: formatTimestamp(start || Date.now()),
    durationSeconds: stop && start ? Math.max(0, stop - start) : 0,
    liveStartedAt: 0,
    qth: profile?.qth || '',
    grid: '',
    device: profile?.device || '',
    power: profile?.power || '',
    mode: 'DMR',
    comment: [
      item.SourceName,
      item.DestinationName,
      item.Event,
      item.SourceID ? `ID ${item.SourceID}` : ''
    ]
      .filter(Boolean)
      .join(' / '),
    relayName: targetName || `BrandMeister TG${item.DestinationID || fmoConfig.bmTalkgroup}`,
    sourceLabel: 'BM网络',
    isSpeaking: item.Event === 'Session-Start',
    raw: item
  }
}

const upsertBmCandidate = (candidate) => {
  if (!candidate?.callsign) return
  const candidateTime = new Date(candidate.time).getTime()
  fmoCandidates.value = [
    candidate,
    ...fmoCandidates.value.filter((item) => {
      if (item.id === candidate.id || item.bmSessionId === candidate.bmSessionId) return false
      if (item.sourceLabel?.startsWith('BM') && item.callsign === candidate.callsign) {
        const itemTime = new Date(item.time).getTime()
        if (Number.isFinite(itemTime) && Number.isFinite(candidateTime)) {
          return Math.abs(candidateTime - itemTime) > 60 * 1000
        }
      }
      return true
    })
  ].slice(0, 20)
  syncControlTxFromTopCandidate()
}

const syncControlTxFromBmCandidate = (candidate, { startupHistory = false } = {}) => {
  if (!candidate?.callsign || startupHistory || !isControlCandidate(candidate)) return
  const eventName = String(candidate.raw?.Event || candidate.raw?.event || candidate.raw?.Status || '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
  const isStopEvent = /stop|end|term|timeout/.test(eventName)
  const isStartEvent = !isStopEvent && (/start|begin|tx|transmit|talk|speaking|voice/.test(eventName) || candidate.isSpeaking || candidate.sourceLabel === 'BM实时')
  const activityKey = getCandidateActivityKey(candidate)
  if (isStopEvent) {
    lastTopControlCandidateKey.value = activityKey
    stopControlTxSpeaking(candidate.time || nowForInput())
    return
  }
  if (!isStartEvent) return
  lastTopControlCandidateKey.value = activityKey
  const nextControlTx = { ...candidate, sourceLabel: 'BM实时', isSpeaking: true }
  updateControlTxInfo(nextControlTx)
  scheduleControlTxStaleStop(nextControlTx, activityKey)
}

const isBmControlPayload = (call) => {
  const controlCallsign = normalizeCallsign(activityConfig.controlCallsign)
  if (!controlCallsign) return false
  const payloadCallsign =
    canonicalizeMonitoredCallsign(
      call?.SourceCall ||
        call?.sourceCall ||
        call?.SourceCallsign ||
        call?.sourceCallsign ||
        call?.Callsign ||
        call?.callsign ||
        ''
    ) ||
    extractCallsignFromText(call?.SourceName || call?.sourceName || call?.Name || call?.name || '')
  return Boolean(payloadCallsign && isSameCoreCallsign(payloadCallsign, controlCallsign))
}

const formatBmDeviceQth = (device, callsign = '') =>
  localizeBmQth([device.city, device.country].filter(Boolean).join(', '), callsign || device.callsign)

const enrichBmCandidate = async (candidate) => {
  const id = String(candidate?.sourceId || candidate?.raw?.SourceID || '').replace(/\D+/g, '')
  if (!id) return
  try {
    let device = bmDeviceCache.get(id)
    if (device === undefined) {
      const response = await fetch(serverApiPath(`/api/brandmeister/device?id=${encodeURIComponent(id)}`))
      const result = await response.json()
      device = result?.device || null
      bmDeviceCache.set(id, device)
    }
    if (!device) return
    const qth = formatBmDeviceQth(device, candidate.callsign)
    const next = {
      qth,
      device: [device.hardware, device.firmware].filter(Boolean).join(' / '),
      power: device.pep ? `${device.pep}W` : '',
      comment: [
        candidate.comment,
        device.website,
        device.lat && device.lng ? `${device.lat},${device.lng}` : ''
      ]
        .filter(Boolean)
        .join(' / ')
    }
    fmoCandidates.value = fmoCandidates.value.map((item) =>
      item.id === candidate.id
        ? {
            ...item,
            qth: item.qth || next.qth,
            device: item.device || next.device,
            power: item.power || next.power,
            comment: next.comment
          }
        : item
    )
  } catch (error) {
    console.warn('BM 设备资料读取失败:', id, error)
  }
}

const handleBmPacket = (packet, talkgroup, displayName = '') => {
  if (packet.startsWith('0')) {
    bmSocket.value?.send('40')
    return
  }
  if (packet === '2') {
    bmSocket.value?.send('3')
    return
  }
  if (packet.startsWith('40')) {
    bmSocket.value?.send(`42["join","dst_${talkgroup}"]`)
    bmSocket.value?.send(
      `42["searchMongo",${JSON.stringify({ query: `DestinationID = ${talkgroup}`, amount: 80 })}]`
    )
    currentRelayName.value = displayName || `BrandMeister TG${talkgroup}`
    fmoStatus.value = i18nText(
      `${displayName || 'BM'} 实时监听中 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`,
      `${displayName || 'BM'} live monitoring ${new Date().toLocaleTimeString('en-US', { hour12: false })}`
    )
    return
  }
  if (!packet.startsWith('42')) return
  let eventPayload
  try {
    eventPayload = JSON.parse(packet.slice(2))
  } catch {
    return
  }
  if (eventPayload?.[0] !== 'mqtt') return
  let call
  try {
    call = JSON.parse(eventPayload?.[1]?.payload || '{}')
  } catch {
    return
  }
  if (String(call.DestinationID || '') !== talkgroup) return
  const candidate = normalizeBmQso(call, fmoCandidates.value.length, displayName || `BrandMeister TG${talkgroup}`)
  if (!candidate) return
  const isStartupHistory = eventPayload?.[1]?.topic === 'LH-Startup'
  candidate.sourceLabel = isStartupHistory ? 'BM最近通联' : 'BM实时'
  if (isStartupHistory) candidate.isSpeaking = false
  upsertBmCandidate(candidate)
  if (isBmControlPayload(call)) {
    syncControlTxFromBmCandidate(candidate, { startupHistory: isStartupHistory })
  }
  enrichBmCandidate(candidate)
  fmoStatus.value = `BM ${candidate.callsign} ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`
}

const handleFmoEvent = (message) => {
  if (message?.type !== 'qso' || message?.subType !== 'callsign') return
  const data = message?.data || {}
  const now = Date.now()
  const callsign = canonicalizeMonitoredCallsign(data.callsign || data.toCallsign || '')
  const relayName = firstValue(data.relayName, data.serverName, data.stationName)
  const isHost = !!data.isHost
  const eventName = String(data.Event || data.event || data.status || data.state || '').toLowerCase()
  const isStartEvent =
    data.isSpeaking === true ||
    data.speaking === true ||
    data.transmitting === true ||
    /start|begin|tx|transmit|talk|speaking/.test(eventName)
  if (relayName) currentRelayName.value = relayName

  if (isStartEvent && callsign) {
    const grid = firstValue(data.grid, data.toGrid, data.gridsquare)
    const qth = firstValue(data.qth, data.address, data.location)
    const previousHistory = fmoSpeakingHistory.value.map((item) =>
      item.endTime ? item : { ...item, endTime: now }
    )
    const withoutCurrent = previousHistory.filter((item) => item.callsign !== callsign)
    fmoSpeakingHistory.value = [
      {
        callsign,
        grid,
        qth,
        startTime: now,
        endTime: null,
        serverName: relayName || currentRelayName.value,
        serverUid: data.serverUid || data.uid || '',
        detectedMode: inferMonitoredMode(data.callsign || data.toCallsign),
        displayCallsign: toHalfWidth(data.callsign || data.toCallsign || '').trim().toUpperCase(),
        latitude: data.latitude ?? data.lat,
        longitude: data.longitude ?? data.lon ?? data.lng,
        isHost
      },
      ...withoutCurrent
    ].slice(0, 40)
    currentLiveCallsign.value = callsign
    rebuildFmoCandidatesFromDashboardModel()
    fmoStatus.value = i18nText(`实时 ${callsign}`, `Live ${callsign}`)
    return
  }

  const endedCallsign = callsign || currentLiveCallsign.value
  if (!endedCallsign) {
    fmoSpeakingHistory.value = fmoSpeakingHistory.value.map((item) =>
      item.endTime ? item : { ...item, endTime: now }
    )
    if (controlTxInfo.value?.isSpeaking && isSameCoreCallsign(currentLiveCallsign.value, controlTxInfo.value.callsign)) {
      stopControlTxSpeaking(formatTimestamp(Math.floor(now / 1000)))
    }
    currentLiveCallsign.value = ''
    rebuildFmoCandidatesFromDashboardModel()
    return
  }
  fmoSpeakingHistory.value = fmoSpeakingHistory.value.map((item) =>
    item.callsign === endedCallsign
      ? {
          ...item,
          endTime: item.endTime || now
        }
      : item
  )
  if (
    isSameCoreCallsign(endedCallsign, activityConfig.controlCallsign) ||
    isSameCoreCallsign(endedCallsign, controlTxInfo.value?.callsign) ||
    isHost
  ) {
    stopControlTxSpeaking(formatTimestamp(Math.floor(now / 1000)))
  }
  rebuildFmoCandidatesFromDashboardModel()
  if (currentLiveCallsign.value === endedCallsign) currentLiveCallsign.value = ''
}

const closeFmoClient = () => {
  if (bmSocket.value) {
    try {
      bmSocket.value.close()
    } catch {
      /* ignore close errors */
    }
    bmSocket.value = null
  }
  if (fmoEventsClient.value) {
    fmoEventsClient.value.close()
    fmoEventsClient.value = null
  }
  if (fmoClient.value) {
    fmoClient.value.close()
    fmoClient.value = null
  }
}

const nextMonitorRequestId = () => {
  monitorRequestId.value += 1
  return monitorRequestId.value
}

const isCurrentMonitorRequest = (requestId, source = fmoConfig.source) =>
  monitorRequestId.value === requestId && fmoConfig.source === source

const refreshCurrentRelayName = async (client = fmoClient.value) => {
  if (!client) return
  try {
    const current = await client.getCurrentStation()
    currentRelayName.value =
      current?.name || current?.relayName || current?.serverName || currentRelayName.value
  } catch (error) {
    console.warn('FMO 当前中继读取失败:', error)
  }
}

const getFmoEventSocketState = () => fmoEventsClient.value?.socket?.readyState

const hasActiveFmoEventsClient = () => {
  const state = getFmoEventSocketState()
  return state === WebSocket.OPEN || state === WebSocket.CONNECTING
}

const connectFmoEvents = async (host) => {
  if (fmoEventsClient.value) {
    const isSameTarget =
      fmoEventsClient.value.host === host && fmoEventsClient.value.protocol === fmoConfig.protocol
    if (isSameTarget) {
      await fmoEventsClient.value.connect()
      return fmoEventsClient.value
    }
    fmoEventsClient.value.close()
    fmoEventsClient.value = null
  }

  const eventsClient = new FmoEventsClient({
    host,
    protocol: fmoConfig.protocol,
    ...localProxyFetchOptions(),
    onEvent(message) {
      if (fmoConfig.source === 'fmo') handleFmoEvent(message)
    },
    onStatus(status) {
      if (fmoConfig.source !== 'fmo') return
      if (status === 'connected') {
        fmoStatus.value = currentLiveCallsign.value ? fmoStatus.value : i18nText('实时事件已连接', 'Live events connected')
      }
      if (status === 'reconnecting') fmoStatus.value = i18nText('实时事件重连中', 'Live events reconnecting')
      if (status === 'disconnected') fmoStatus.value = i18nText('实时事件已断开', 'Live events disconnected')
    }
  })

  fmoEventsClient.value = eventsClient
  try {
    await eventsClient.connect()
    return eventsClient
  } catch (error) {
    if (fmoEventsClient.value === eventsClient) fmoEventsClient.value = null
    eventsClient.close()
    throw error
  }
}

const connectFmoApi = async (host) => {
  const isSameTarget =
    fmoClient.value?.host === host && fmoClient.value?.protocol === fmoConfig.protocol
  if (isSameTarget && fmoClient.value?.socket?.readyState === WebSocket.OPEN) return fmoClient.value
  if (fmoClient.value && !isSameTarget) {
    fmoClient.value.close()
    fmoClient.value = null
  }

  const apiClient = new FmoClient({ host, protocol: fmoConfig.protocol, ...localProxyFetchOptions() })
  await apiClient.connect()
  fmoClient.value = apiClient
  await refreshCurrentRelayName(apiClient)
  return apiClient
}

const showFmoApiFallbackNotice = (message) => {
  const now = Date.now()
  if (now - fmoApiWarningShownAt.value < 30000) return
  fmoApiWarningShownAt.value = now
  showNotice(message)
}

const connectFmo = async () => {
  const host = normalizeHost(fmoConfig.host)
  if (!isValidHostAddress(host)) {
    showNotice(i18nText('请输入有效的 FMO 地址', 'Enter a valid FMO address.'))
    return null
  }

  fmoStatus.value = i18nText('连接 FMO 实时事件', 'Connecting FMO live events')
  let eventsClient = null
  let eventError = null

  try {
    eventsClient = await connectFmoEvents(host)
  } catch (error) {
    eventError = error
    console.warn('FMO 实时事件不可用:', error)
    fmoStatus.value = i18nText('实时事件不可用', 'Live events unavailable')
  }

  try {
    const apiClient = await connectFmoApi(host)
    if (fmoConfig.source === 'fmo') {
      fmoStatus.value = i18nText(`FMO 已连接 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, `FMO connected ${new Date().toLocaleTimeString('en-US', { hour12: false })}`)
    }
    return apiClient
  } catch (error) {
    console.warn('FMO 控制接口不可用:', error)
    if (eventsClient || hasActiveFmoEventsClient()) {
      if (fmoConfig.source === 'fmo') {
        fmoStatus.value = i18nText(`实时监听中 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, `Live monitoring ${new Date().toLocaleTimeString('en-US', { hour12: false })}`)
        showFmoApiFallbackNotice(i18nText('FMO 控制接口超时，已使用实时监听', 'FMO control API timed out; live monitoring is active.'))
      }
      return null
    }
    throw eventError || error
  }
}

const refreshFmoCandidates = async () => {
  if (publicNetworkWarning.value) {
    showNotice(publicNetworkWarning.value)
    fmoStatus.value = i18nText('当前网络环境不能直连 FMO', 'Current network cannot directly access FMO.')
    return
  }
  const host = normalizeHost(fmoConfig.host)
  if (!isValidHostAddress(host)) {
    showNotice(i18nText('请输入有效的 FMO 地址', 'Enter a valid FMO address.'))
    return
  }

  const requestId = nextMonitorRequestId()
  fmoRefreshing.value = true
  try {
    if (isPublicWebVersion.value && isLocalProxyAutoEnabled.value && !(await checkLocalProxy({ force: true }))) {
      fmoStatus.value = t('localProxyDisconnected')
      showNotice(i18nText('未检测到浏览器插件，请下载并启用 Chrome / Edge 插件。', 'Browser extension not detected. Download and enable the Chrome / Edge extension.'))
      desktopDownloadOpen.value = true
      return
    }
    let client = fmoClient.value || (await connectFmo())
    if (!isCurrentMonitorRequest(requestId, 'fmo')) return
    if (client) await refreshCurrentRelayName(client)
    if (!isCurrentMonitorRequest(requestId, 'fmo')) return
    if (!currentLiveCallsign.value) {
      fmoStatus.value = i18nText(`实时监听中 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, `Live monitoring ${new Date().toLocaleTimeString('en-US', { hour12: false })}`)
    }
  } catch (error) {
    console.error(error)
    closeFmoClient()
    fmoStatus.value = i18nText('连接失败', 'Connection failed')
    showNotice(error?.message || i18nText('FMO 连接失败', 'FMO connection failed.'))
  } finally {
    if (isCurrentMonitorRequest(requestId, 'fmo')) fmoRefreshing.value = false
  }
}

const refreshMmdvmCandidates = async () => {
  if (publicNetworkWarning.value) {
    showNotice(publicNetworkWarning.value)
    fmoStatus.value = i18nText('当前网络环境不能直连 MMDVM', 'Current network cannot directly access MMDVM.')
    return
  }
  const host = normalizeHost(fmoConfig.mmdvmHost)
  if (!isValidHostAddress(host)) {
    showNotice(i18nText('请输入有效的 MMDVM 地址', 'Enter a valid MMDVM address.'))
    return
  }

  const requestId = nextMonitorRequestId()
  closeFmoClient()
  fmoRefreshing.value = true
  try {
    if (isPublicWebVersion.value && isLocalProxyAutoEnabled.value && !(await checkLocalProxy({ force: true }))) {
      fmoStatus.value = t('localProxyDisconnected')
      showNotice(i18nText('未检测到浏览器插件，请下载并启用 Chrome / Edge 插件。', 'Browser extension not detected. Download and enable the Chrome / Edge extension.'))
      desktopDownloadOpen.value = true
      return
    }
    fmoStatus.value = i18nText('读取 MMDVM Last Heard', 'Reading MMDVM Last Heard')
    const result = await fetchMmdvmLastHeard(host, { ...localProxyFetchOptions(), includeDashboard: false })
    if (!isCurrentMonitorRequest(requestId, 'mmdvm')) return
    const selectedTimeslot = fmoConfig.mmdvmTimeslot === 'all' ? '' : fmoConfig.mmdvmTimeslot
    const timeslotRows = result.rows.filter(
      (row) => !selectedTimeslot || normalizeMmdvmTimeslot(row.timeslot) === selectedTimeslot
    )
    if (mmdvmTimeslotTargets.host !== host) {
      mmdvmTimeslotTargets.host = host
      mmdvmTimeslotTargets.TS1 = ''
      mmdvmTimeslotTargets.TS2 = ''
    }
    if (selectedTimeslot) {
      const detectedTarget = timeslotRows.find((row) => row.target)?.target || ''
      if (detectedTarget && !mmdvmTimeslotTargets[selectedTimeslot]) {
        mmdvmTimeslotTargets[selectedTimeslot] = detectedTarget
      }
      currentRelayName.value = mmdvmTimeslotTargets[selectedTimeslot] || `${selectedTimeslot} Last Heard`
    } else {
      currentRelayName.value = 'MMDVM Last Heard'
    }
    fmoCandidates.value = timeslotRows
      .map((row, index) => normalizeMmdvmQso(row, index, row.target || currentRelayName.value))
      .filter(Boolean)
      .slice(0, 20)
    syncControlTxFromTopCandidate()
    fmoStatus.value = i18nText(`MMDVM 已刷新 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, `MMDVM refreshed ${new Date().toLocaleTimeString('en-US', { hour12: false })}`)
  } catch (error) {
    if (!isCurrentMonitorRequest(requestId, 'mmdvm')) return
    console.error(error)
    fmoStatus.value = i18nText('MMDVM 读取失败', 'MMDVM read failed')
    showNotice(error?.message || i18nText('MMDVM 页面读取失败', 'Failed to read MMDVM page.'))
  } finally {
    if (isCurrentMonitorRequest(requestId, 'mmdvm')) fmoRefreshing.value = false
  }
}

const refreshHamboxCandidates = async () => {
  if (publicNetworkWarning.value) {
    showNotice(publicNetworkWarning.value)
    fmoStatus.value = i18nText('当前网络环境不能直连 HAMBOX', 'Current network cannot directly access HAMBOX.')
    return
  }
  const host = normalizeHost(fmoConfig.hamboxHost)
  if (!isValidHostAddress(host)) {
    showNotice(i18nText('请输入有效的 HAMBOX 地址', 'Enter a valid HAMBOX address.'))
    return
  }

  const requestId = nextMonitorRequestId()
  closeFmoClient()
  fmoRefreshing.value = true
  try {
    if (isPublicWebVersion.value && isLocalProxyAutoEnabled.value && !(await checkLocalProxy({ force: true }))) {
      fmoStatus.value = t('localProxyDisconnected')
      showNotice(i18nText('未检测到浏览器插件，请下载并启用 Chrome / Edge 插件。', 'Browser extension not detected. Download and enable the Chrome / Edge extension.'))
      desktopDownloadOpen.value = true
      return
    }
    fmoStatus.value = i18nText('读取 HAMBOX Last Heard', 'Reading HAMBOX Last Heard')
    const result = await fetchHamboxLastHeard(host, localProxyFetchOptions())
    if (!isCurrentMonitorRequest(requestId, 'hambox')) return
    currentRelayName.value = result.target || 'HAMBOX'
    fmoCandidates.value = result.rows
      .map((row, index) => normalizeHamboxQso(row, index, result.target))
      .filter(Boolean)
      .slice(0, 20)
    syncControlTxFromTopCandidate()
    fmoStatus.value = i18nText(`HAMBOX 已刷新 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`, `HAMBOX refreshed ${new Date().toLocaleTimeString('en-US', { hour12: false })}`)
  } catch (error) {
    if (!isCurrentMonitorRequest(requestId, 'hambox')) return
    console.error(error)
    fmoStatus.value = i18nText('HAMBOX 读取失败', 'HAMBOX read failed')
    showNotice(error?.message || i18nText('HAMBOX 数据读取失败', 'Failed to read HAMBOX data.'))
  } finally {
    if (isCurrentMonitorRequest(requestId, 'hambox')) fmoRefreshing.value = false
  }
}

const refreshBrandmeisterCandidates = async ({ talkgroup: requestedTalkgroup = '', source = 'bm', displayName = '' } = {}) => {
  const talkgroup = String(requestedTalkgroup || fmoConfig.bmTalkgroup || '').replace(/\D+/g, '')
  if (!talkgroup) {
    showNotice(i18nText('请填写 BrandMeister 通话组 ID', 'Enter a BrandMeister talkgroup ID.'))
    return
  }

  const requestId = nextMonitorRequestId()
  closeFmoClient()
  fmoRefreshing.value = true
  fmoStatus.value = i18nText(`连接 BM TG${talkgroup}`, `Connecting BM TG${talkgroup}`)
  currentRelayName.value = displayName || `BrandMeister TG${talkgroup}`

  const socket = new WebSocket('wss://api.brandmeister.network/lh/socket.io/?EIO=4&transport=websocket')
  bmSocket.value = socket
  socket.addEventListener('open', () => {
    if (!isCurrentMonitorRequest(requestId, source)) return
    fmoRefreshing.value = false
  })
  socket.addEventListener('message', (event) => {
    if (bmSocket.value !== socket || !isCurrentMonitorRequest(requestId, source)) return
    handleBmPacket(String(event.data || ''), talkgroup, displayName)
  })
  socket.addEventListener('error', () => {
    if (bmSocket.value !== socket || !isCurrentMonitorRequest(requestId, source)) return
    fmoRefreshing.value = false
    fmoStatus.value = i18nText('BM 网络连接失败', 'BM network connection failed')
    showNotice(i18nText('BM 网络连接失败，请稍后重试', 'BM network connection failed. Try again later.'))
  })
  socket.addEventListener('close', () => {
    if (bmSocket.value !== socket || !isCurrentMonitorRequest(requestId, source)) return
    bmSocket.value = null
    fmoRefreshing.value = false
    fmoStatus.value = i18nText('BM 网络已断开', 'BM network disconnected')
  })
}

const refreshNetworkModePlaceholder = () => {
  const source = currentMonitorSource.value
  const target = activeMonitorAddress.value
  const endpoint = currentNetworkEndpoint.value
  if (endpoint?.bmTalkgroup) {
    return refreshBrandmeisterCandidates({
      talkgroup: endpoint.bmTalkgroup,
      source: fmoConfig.source,
      displayName: fmoConfig.source === 'ysf'
        ? `YSF Direct ${endpoint.label}`
        : `${source.label} ${endpoint.label}`
    })
  }
  closeFmoClient()
  fmoCandidates.value = []
  fmoLogCandidates.value = []
  fmoSpeakingHistory.value = []
  currentLiveCallsign.value = ''
  const sourceName = sourceDisplayName(source)
  currentRelayName.value = target ? `${sourceName} ${target}` : sourceName
  fmoStatus.value = i18nText(
    `${source.label} 网络监听入口已添加，接口适配待接入`,
    `${sourceName} monitoring placeholder added; adapter pending.`
  )
  showNotice(i18nText(
    endpoint
      ? `${endpoint.label} 暂无已确认的 BM 在线桥接`
      : `请选择一个 ${source.label} 中国区入口`,
    endpoint
      ? `${endpoint.label} has no confirmed BM online bridge.`
      : `Select a China-region ${sourceName} endpoint.`
  ))
}

const refreshYsfCandidates = async () => {
  const endpoint = currentNetworkEndpoint.value
  if (!endpoint) {
    showNotice(i18nText('请选择一个 YSF 反射器', 'Select a YSF reflector.'))
    return
  }
  const requestId = nextMonitorRequestId()
  closeFmoClient()
  fmoRefreshing.value = true
  currentRelayName.value = `${endpoint.id} ${endpoint.name}`.trim()
  fmoStatus.value = i18nText('读取 YSF Reflector Dashboard', 'Reading YSF reflector dashboard')
  try {
    const result = await fetchYsfDashboard(endpoint)
    if (!isCurrentMonitorRequest(requestId, 'ysf')) return
    fmoCandidates.value = result.rows
      .map((row, index) => normalizeYsfQso(row, index, result.target))
      .filter(Boolean)
      .slice(0, 20)
    syncControlTxFromTopCandidate()
    fmoStatus.value = i18nText(
      `YSF 状态已刷新 · ${endpoint.host}:${endpoint.port}`,
      `YSF status refreshed · ${endpoint.host}:${endpoint.port}`
    )
  } catch (error) {
    if (!isCurrentMonitorRequest(requestId, 'ysf')) return
    console.error(error)
    fmoCandidates.value = []
    fmoStatus.value = i18nText('该反射器 Dashboard 暂时无法读取', 'Reflector dashboard is unavailable')
    showNotice(error?.message || i18nText('YSF Dashboard 读取失败', 'Failed to read YSF dashboard.'))
  } finally {
    if (isCurrentMonitorRequest(requestId, 'ysf')) fmoRefreshing.value = false
  }
}

const refreshDstarCandidates = async () => {
  const endpoint = currentNetworkEndpoint.value
  if (!endpoint) {
    showNotice(i18nText('请选择一个 D-Star反射器模块', 'Select a D-Star reflector module.'))
    return
  }
  const requestId = nextMonitorRequestId()
  closeFmoClient()
  fmoRefreshing.value = true
  currentRelayName.value = `${endpoint.reflector} ${endpoint.module} ${endpoint.name}`.trim()
  fmoStatus.value = i18nText('读取 D-Star Last Heard', 'Reading D-Star Last Heard')
  try {
    const result = await fetchDstarLastHeard(endpoint)
    if (!isCurrentMonitorRequest(requestId, 'dstar')) return
    fmoCandidates.value = result.rows
      .map((row, index) => normalizeDstarQso(row, index, result.target))
      .filter(Boolean)
      .slice(0, 20)
    syncControlTxFromTopCandidate()
    fmoStatus.value = i18nText(
      `D-Star 已刷新 · ${result.target}`,
      `D-Star refreshed · ${result.target}`
    )
  } catch (error) {
    if (!isCurrentMonitorRequest(requestId, 'dstar')) return
    console.error(error)
    fmoCandidates.value = []
    fmoStatus.value = i18nText('D-Star Dashboard 暂时无法读取', 'D-Star dashboard is unavailable')
    showNotice(error?.message || i18nText('D-Star Last Heard 读取失败', 'Failed to read D-Star Last Heard.'))
  } finally {
    if (isCurrentMonitorRequest(requestId, 'dstar')) fmoRefreshing.value = false
  }
}

const refreshMonitorCandidates = () => {
  if (fmoConfig.source === 'bm') return refreshBrandmeisterCandidates()
  if (fmoConfig.source === 'mmdvm') return refreshMmdvmCandidates()
  if (fmoConfig.source === 'hambox') return refreshHamboxCandidates()
  if (fmoConfig.source === 'ysf') return refreshYsfCandidates()
  if (fmoConfig.source === 'dstar') return refreshDstarCandidates()
  if (currentMonitorSource.value.addressKind === 'placeholder') {
    closeFmoClient()
    fmoCandidates.value = []
    currentRelayName.value = currentMonitorSource.value.label
    fmoStatus.value = i18nText('监听功能待开发', 'Monitoring is under development')
    return
  }
  if (currentMonitorSource.value.addressKind === 'network') return refreshNetworkModePlaceholder()
  return refreshFmoCandidates()
}

const startFmoAutoRefresh = () => {
  window.clearInterval(fmoRefreshTimer.value)
  if (currentMonitorSource.value.addressKind === 'placeholder') {
    refreshMonitorCandidates()
    return
  }
  if (!fmoConfig.autoRefresh || !activeMonitorAddress.value) return
  refreshMonitorCandidates()
  if (fmoConfig.source === 'bm' || (currentMonitorSource.value.addressKind === 'network' && !['ysf', 'dstar'].includes(fmoConfig.source))) return
  const refreshMs = fmoConfig.source === 'hambox' || fmoConfig.source === 'mmdvm'
    ? 3000
    : fmoConfig.source === 'ysf'
      ? 15000
      : fmoConfig.source === 'dstar'
        ? 10000
      : 10000
  fmoRefreshTimer.value = window.setInterval(refreshMonitorCandidates, refreshMs)
}

const resetMonitorRuntimeState = () => {
  window.clearInterval(fmoRefreshTimer.value)
  closeFmoClient()
  fmoRefreshing.value = false
  fmoCandidates.value = []
  fmoLogCandidates.value = []
  fmoSpeakingHistory.value = []
  controlTxInfo.value = null
  lastTopControlCandidateKey.value = ''
  lastMmdvmControlActivityKey.value = ''
  currentLiveCallsign.value = ''
}

const restartMonitor = ({ immediate = false } = {}) => {
  nextMonitorRequestId()
  window.clearTimeout(monitorRestartTimer.value)
  const run = () => {
    resetMonitorRuntimeState()
    currentRelayName.value =
      fmoConfig.source === 'mmdvm'
        ? 'MMDVM Last Heard'
        : fmoConfig.source === 'hambox'
          ? 'HAMBOX Last Heard'
        : fmoConfig.source === 'bm'
          ? `BrandMeister TG${fmoConfig.bmTalkgroup || ''}`
          : currentMonitorSource.value.addressKind === 'network'
            ? sourceDisplayName(currentMonitorSource.value)
            : i18nText('当前中继/服务器', 'Current Repeater / Server')
    startFmoAutoRefresh()
  }
  if (immediate) {
    run()
    return
  }
  monitorRestartTimer.value = window.setTimeout(run, 150)
}

const changeMonitorSource = (event) => {
  const nextSource = event.target.value
  const oldSource = previousMonitorSource.value
  if (nextSource === oldSource) return
  const hasStarted = records.value.length > 0 || fmoConfig.autoRefresh || fmoCandidates.value.length > 0
  if (hasStarted) {
    showNotice(i18nText('点名活动进行中已切换监听源，当前候选将重新连接获取', 'Monitor source changed during the activity; candidates will reconnect.'), 'top')
  }
  nextMonitorRequestId()
  resetMonitorRuntimeState()
  fmoConfig.source = nextSource
  previousMonitorSource.value = nextSource
}

const submitRecord = () => {
  if (!editingId.value && !assertPublicWebAllowed('add-record')) return
  const callsign = buildRecordCallsign()
  if (!callsign) {
    showNotice(i18nText('请先填写呼号', 'Enter a callsign first.'))
    return
  }
  const existingSessionCount = getSessionRecordCountForCallsign(callsign, editingId.value)
  if (!editingId.value && existingSessionCount) {
    stagedFmoCandidates.value = stagedFmoCandidates.value.filter((candidate) => !isSameCoreCallsign(withDmrCallsign(candidate).callsign, callsign))
    showNotice(i18nText(`${callsign} 本次已记录，不再重复录入`, `${callsign} is already logged in this activity.`))
    return
  }

  const payload = {
    ...form,
    callsign,
    time: editingId.value ? form.time || nowForInput() : nowForInput(),
    activityName: activityConfig.name,
    controlCallsign: normalizeCallsign(activityConfig.controlCallsign),
    controlQth: activityConfig.controlQth,
    controlDevice: activityConfig.controlDevice,
    controlAntenna: activityConfig.controlAntenna,
    updatedAt: new Date().toISOString()
  }

  if (editingId.value) {
    records.value = records.value.map((record) =>
      record.id === editingId.value ? { ...record, ...payload } : record
    )
    showNotice(i18nText('记录已更新', 'Record updated.'))
  } else {
    const serial = nextRecordSerial.value
    records.value = [
      ...records.value,
      {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        serial,
        ...payload
      }
    ]
    activityConfig.nextSerial = serial + 1
    showNotice(i18nText('已加入点名记录', 'Record added.'))
  }

  updateProfile(payload)
  resetForm()
}

const fillDraftFromRecord = (target, record) => {
  const callsignParts = splitRecordCallsign(record.callsign)
  Object.assign(target, {
    prefix: callsignParts.prefix,
    callsign: callsignParts.callsign,
    time: record.time || nowForInput(),
    qth: record.qth || '',
    device: record.device || '',
    antenna: record.antenna || '',
    power: record.power || '',
    mode: record.mode || 'FM',
    signal: record.signal || '',
    remarks: record.remarks || ''
  })
}

const editRecord = (record) => {
  fillDraftFromRecord(form, record)
  editingId.value = record.id
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

const openRecordEditor = (record) => {
  editingRecordId.value = record.id
  fillDraftFromRecord(editDraft, record)
  recordEditorOpen.value = true
}

const closeRecordEditor = () => {
  recordEditorOpen.value = false
  editingRecordId.value = ''
}

const saveRecordEditor = () => {
  const callsign = buildCallsignFromParts(editDraft.prefix, editDraft.callsign)
  if (!callsign) {
    showNotice(i18nText('请填写呼号', 'Enter a callsign.'))
    return
  }
  const existing = records.value.find((record) => record.id === editingRecordId.value)
  if (!existing) {
    closeRecordEditor()
    return
  }
  const payload = {
    ...existing,
    callsign,
    time: editDraft.time || existing.time || nowForInput(),
    qth: editDraft.qth,
    device: editDraft.device,
    antenna: editDraft.antenna,
    power: editDraft.power,
    mode: editDraft.mode,
    signal: editDraft.signal,
    remarks: editDraft.remarks,
    updatedAt: new Date().toISOString()
  }
  records.value = records.value.map((record) =>
    record.id === editingRecordId.value ? payload : record
  )
  updateProfile(payload)
  closeRecordEditor()
  showNotice(i18nText('记录已修改', 'Record saved.'))
}

const removeRecord = (id) => {
  records.value = records.value.filter((record) => record.id !== id)
  selectedRecordIds.value = selectedRecordIds.value.filter((recordId) => recordId !== id)
  if (editingId.value === id) resetForm()
  if (editingRecordId.value === id) closeRecordEditor()
  showNotice(i18nText('记录已删除', 'Record deleted.'))
}

const toggleAllFilteredRecords = () => {
  if (allFilteredSelected.value) {
    const filteredIds = new Set(filteredRecords.value.map((record) => record.id))
    selectedRecordIds.value = selectedRecordIds.value.filter((id) => !filteredIds.has(id))
    return
  }
  selectedRecordIds.value = [
    ...new Set([...selectedRecordIds.value, ...filteredRecords.value.map((record) => record.id)])
  ]
}

const removeSelectedRecords = () => {
  if (!selectedRecordIds.value.length) return
  const selected = new Set(selectedRecordIds.value)
  records.value = records.value.filter((record) => !selected.has(record.id))
  selectedRecordIds.value = []
  showNotice(i18nText('已删除选中记录', 'Selected records deleted.'))
}

const finishRecordDrag = () => {
  draggedRecordId.value = ''
  dragOverRecordId.value = ''
}

const startRecordDrag = (event, record) => {
  draggedRecordId.value = record.id
  dragOverRecordId.value = ''
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', record.id)
}

const markRecordDragTarget = (record) => {
  if (draggedRecordId.value && draggedRecordId.value !== record.id) {
    dragOverRecordId.value = record.id
  }
}

const dropRecordAt = (record) => {
  if (!draggedRecordId.value || draggedRecordId.value === record.id) {
    finishRecordDrag()
    return
  }
  records.value = reorderRecordSequence(
    displayRecords.value,
    draggedRecordId.value,
    record.id,
    nextRecordSerial.value - 1
  )
  activityConfig.nextSerial = Math.max(
    ...records.value.map((item) => normalizeRecordSerial(item.serial) || 0),
    0
  ) + 1
  finishRecordDrag()
  showNotice(i18nText('记录顺序和序号已更新', 'Record order and serials updated.'))
}

const clearAll = () => {
  if (!records.value.length) return
  const confirmed = window.confirm(i18nText('确认清空本次点名记录？建议先导出 Excel 或 JSON 备份。', 'Clear all records in this check-in? Export Excel or JSON first if needed.'))
  if (!confirmed) return
  records.value = []
  resetForm()
  showNotice(i18nText('已清空记录', 'Records cleared.'))
}

const openSerialEditor = () => {
  serialEditorDraft.value = String(displayedRecordedCount.value)
  serialEditorOpen.value = true
}

const closeSerialEditor = () => {
  serialEditorOpen.value = false
}

const applySerialEditor = () => {
  const recordedCount = Number(String(serialEditorDraft.value).trim())
  if (!Number.isInteger(recordedCount) || recordedCount < 0) {
    showNotice(i18nText('已记录条数需要填写非负整数', 'Logged count must be a non-negative integer.'))
    return
  }
  const highestExistingSerial = records.value.reduce(
    (highest, record) => Math.max(highest, normalizeRecordSerial(record.serial) || 0),
    0
  )
  const nextSerial = Math.max(recordedCount, highestExistingSerial) + 1
  activityConfig.nextSerial = nextSerial
  closeSerialEditor()
  showNotice(i18nText(
    `已记录 ${nextRecordSerial.value - 1} 条，当前序号从 ${nextRecordSerial.value} 开始`,
    `${nextRecordSerial.value - 1} logged; current serial starts at ${nextRecordSerial.value}.`
  ))
}

const makeRows = () =>
  sortedRecords.value.map((record) => ({
    序号: normalizeRecordSerial(record.serial) || '',
    呼号: record.callsign,
    QTH: record.qth,
    设备: record.device,
    天线: record.antenna,
    功率: record.power,
    方式: record.mode || record.remarks,
    '通联时间 (BJT)': formatClock(record.time)
  }))

const getExportTimeRange = () => {
  if (!sortedRecords.value.length) return ''
  const first = formatClock(sortedRecords.value[0].time)
  const last = formatClock(sortedRecords.value.at(-1).time)
  return first && last ? `${first}--${last}` : first || last
}

const escapeHtml = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

const blobToBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || '').split(',').pop() || '')
    reader.onerror = () => reject(reader.error || new Error('Blob read failed'))
    reader.readAsDataURL(blob)
  })

const saveBlobToLocalShell = async (blob, filename, { picker = true } = {}) => {
  const response = await fetch('/api/local-file', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      filename,
      picker,
      type: blob.type || 'application/octet-stream',
      dataBase64: await blobToBase64(blob)
    })
  })
  const data = await response.json().catch(() => null)
  if (data?.cancelled) {
    const error = new Error('Save cancelled')
    error.name = 'AbortError'
    throw error
  }
  if (!response.ok || !data?.ok) {
    throw new Error(data?.error || i18nText('本地文件保存失败', 'Local file save failed.'))
  }
  return data
}

const downloadBlob = async (blob, filename, options = {}) => {
  if (isLocalWebViewShell()) {
    return saveBlobToLocalShell(blob, filename, options)
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = filename
  link.click()
  URL.revokeObjectURL(link.href)
  return { ok: true, path: filename }
}

const getExcelFilename = () => {
  const exportTitle = activityConfig.name || getDefaultActivityName()
  const safeTitle = String(exportTitle).replace(/[\\\\/:*?"<>|\\s]+/g, '').slice(0, 40)
  return `${safeTitle || 'HAM台网点名记录'}.xlsx`
}

const getAdifFilename = () => {
  const exportTitle = activityConfig.name || getDefaultActivityName()
  const safeTitle = String(exportTitle).replace(/[\\\\/:*?"<>|\\s]+/g, '').slice(0, 40)
  return `${safeTitle || 'HAM台网点名记录'}.adi`
}

const normalizeAdifValue = (value) =>
  String(value ?? '')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('<', ' ')
    .replaceAll('>', ' ')
    .trim()

const adifField = (name, value) => {
  const text = normalizeAdifValue(value)
  if (!text) return ''
  return `<${name}:${Array.from(text).length}>${text}`
}

const formatAdifTimestamp = (date = new Date()) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `${year}${month}${day} ${hours}${minutes}${seconds}`
}

const getRecordDate = (value) => {
  if (!value) return new Date()
  const text = String(value)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
    const [datePart, timePart = '00:00'] = text.split('T')
    const [year, month, day] = datePart.split('-').map(Number)
    const [hour, minute, second = 0] = timePart.split(':').map(Number)
    return new Date(year, month - 1, day, hour, minute, second || 0)
  }
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? new Date() : date
}

const buildAdifContent = () => {
  const lines = [
    adifField('ADIF_VER', '3.1.6'),
    adifField('PROGRAMID', 'HAM Net Check-in'),
    adifField('PROGRAMVERSION', appVersion),
    adifField('CREATED_TIMESTAMP', formatAdifTimestamp()),
    '<EOH>'
  ]
  const stationCallsign = normalizeCallsign(activityConfig.controlCallsign)
  const stationComment = activityConfig.name || getDefaultActivityName()
  sortedRecords.value.forEach((record) => {
    const date = getRecordDate(record.time)
    const qsoDate = formatAdifTimestamp(date).slice(0, 8)
    const timeOn = formatAdifTimestamp(date).slice(9)
    const signal = normalizeAdifValue(record.signal || '59')
    const fields = [
      adifField('CALL', normalizeCallsign(record.callsign)),
      adifField('STATION_CALLSIGN', stationCallsign),
      adifField('QSO_DATE', qsoDate),
      adifField('TIME_ON', timeOn),
      adifField('MODE', record.mode || 'FM'),
      adifField('RST_SENT', signal),
      adifField('RST_RCVD', signal),
      adifField('COMMENT', 'via HAM Net Check-in'),
      adifField('QTH', record.qth),
      adifField('MY_QTH', activityConfig.controlQth),
      adifField('APP_HAM_CHECKIN_LOGID', String(normalizeRecordSerial(record.serial) || '')),
      adifField('APP_HAM_CHECKIN_ACTIVITY', stationComment),
      adifField('APP_HAM_CHECKIN_DEVICE', record.device),
      adifField('APP_HAM_CHECKIN_MY_DEVICE', activityConfig.controlDevice),
      adifField('APP_HAM_CHECKIN_ANTENNA', record.antenna),
      adifField('APP_HAM_CHECKIN_MY_ANTENNA', activityConfig.controlAntenna),
      adifField('APP_HAM_CHECKIN_POWER', record.power),
      adifField('APP_HAM_CHECKIN_MY_POWER', activityConfig.controlPower),
      adifField('APP_HAM_CHECKIN_COMMENT_UTF8', record.remarks)
    ].filter(Boolean)
    if (fields.length) lines.push(`${fields.join(' ')} <EOR>`)
  })
  return `${lines.filter(Boolean).join('\n')}\n`
}

const buildExcelWorkbook = (columnOptions) => {
  const rows = makeRows()
  const columns = getExcelColumns(columnOptions)
  const headers = columns.map((column) => column.header)
  const exportTitle = activityConfig.name || getDefaultActivityName()
  const exportTimeRange = getExportTimeRange()
  const controlCallsign = normalizeCallsign(activityConfig.controlCallsign)
  const controlPower = activityConfig.controlPower || ''
  const controlLine = [
    controlCallsign,
    activityConfig.controlQth,
    activityConfig.controlDevice,
    activityConfig.controlAntenna,
    controlPower,
    exportTimeRange
  ]
    .filter(Boolean)
    .join('  ')

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'HAM台网点名主控台'
  workbook.created = new Date()
  const worksheet = workbook.addWorksheet('台网日志', {
    views: [{ showGridLines: true }]
  })
  worksheet.columns = columns.map(({ key, width }) => ({ key, width }))
  worksheet.mergeCells(1, 1, 1, columns.length)
  worksheet.mergeCells(2, 1, 2, columns.length)
  worksheet.getCell('A1').value = exportTitle
  worksheet.getCell('A2').value = controlLine
  worksheet.addRow(headers)
  const controlValues = {
    sn: '主控',
    callsign: controlCallsign,
    qth: activityConfig.controlQth,
    device: activityConfig.controlDevice,
    antenna: activityConfig.controlAntenna,
    power: controlPower,
    mode: '',
    time: exportTimeRange
  }
  worksheet.addRow(columns.map((column) => controlValues[column.key] || ''))
  rows.forEach((row) => {
    worksheet.addRow(headers.map((header) => row[header] || ''))
  })
  worksheet.addRow(['本日志由 HAM台网点名主控台 自动生成，技术支持BH1JSS'])
  worksheet.mergeCells(worksheet.rowCount, 1, worksheet.rowCount, columns.length)

  const thinBorder = { style: 'thin', color: { argb: 'FF000000' } }
  worksheet.eachRow((row, rowNumber) => {
    row.height = rowNumber === 1 ? 30 : 21
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.numFmt = '@'
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      cell.font = {
        name: 'Microsoft YaHei',
        size: rowNumber === 1 ? 18 : 11,
        bold: rowNumber === 1 || rowNumber === 3 || rowNumber === 4
      }
      if (rowNumber >= 3 && rowNumber < worksheet.rowCount) {
        cell.border = {
          top: thinBorder,
          left: thinBorder,
          bottom: thinBorder,
          right: thinBorder
        }
      }
      if (rowNumber === 3) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }
      }
      if (rowNumber === 4) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } }
      }
    })
  })
  worksheet.getCell('A2').alignment = { horizontal: 'right', vertical: 'middle' }
  const foot = worksheet.getRow(worksheet.rowCount)
  foot.getCell(1).font = {
    name: 'Microsoft YaHei',
    size: 10,
    italic: true,
    color: { argb: 'FF008000' }
  }
  foot.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' }
  return workbook
}

const createExcelBlob = async (columnOptions) => {
  const buffer = await buildExcelWorkbook(columnOptions).xlsx.writeBuffer()
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  })
}

const exportExcel = async (columnOptions) => {
  if (!assertPublicWebAllowed('download-excel')) return
  const filename = getExcelFilename()
  const result = await downloadBlob(await createExcelBlob(columnOptions), filename, { picker: true })
  markPublicDownloadUsed('excel')
  saveCheckinToServer({ silent: true }).catch(() => {})
  sendClientMetric('excel-export-local', {
    localFile: true,
    silent: false,
    format: 'excel',
    filename,
    activityName: activityConfig.name || getDefaultActivityName(),
    registered: hasApprovedProfileAccess.value
  })
  showNotice(result?.path ? i18nText(`Excel 已保存：${result.path}`, `Excel saved: ${result.path}`) : i18nText('Excel 已导出', 'Excel exported.'))
}

const openExcelColumnSelector = () => {
  Object.assign(manualExcelColumns, {
    antenna: true,
    power: true,
    mode: true
  })
  excelColumnSelectorOpen.value = true
}

const closeExcelColumnSelector = () => {
  excelColumnSelectorOpen.value = false
}

const confirmManualExcelExport = async () => {
  closeExcelColumnSelector()
  await exportExcel({ ...manualExcelColumns })
}

const exportAdif = async () => {
  if (!records.value.length) {
    showNotice(i18nText('暂无记录可导出', 'No records to export.'))
    return
  }
  if (!assertPublicWebAllowed('download-adif')) return
  const blob = new Blob([buildAdifContent()], {
    type: 'application/octet-stream;charset=utf-8'
  })
  const filename = getAdifFilename()
  const result = await downloadBlob(blob, filename, { picker: true })
  markPublicDownloadUsed('adif')
  sendClientMetric('adif-export-local', {
    localFile: true,
    silent: false,
    format: 'adif',
    filename,
    activityName: activityConfig.name || getDefaultActivityName(),
    registered: hasApprovedProfileAccess.value
  })
  showNotice(result?.path ? i18nText(`ADIF 已保存：${result.path}`, `ADIF saved: ${result.path}`) : i18nText('ADIF 已导出', 'ADIF exported.'))
}

const writeBlobToHandle = async (handle, blob) => {
  const writable = await handle.createWritable()
  await writable.write(blob)
  await writable.close()
}

const saveLocalExcelFile = async ({ silent = false, allowPicker = true } = {}) => {
  if (!allowPicker && !excelFileHandle.value) return false
  if (isPublicWebVersion.value && allowPicker && !assertPublicWebAllowed('download-excel')) return false
  const blob = await createExcelBlob()
  const filename = getExcelFilename()
  if (window.showSaveFilePicker) {
    if (!excelFileHandle.value) {
      if (!allowPicker) return false
      excelFileHandle.value = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [
          {
            description: i18nText('Excel 表格', 'Excel workbook'),
            accept: {
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx']
            }
          }
        ]
      })
    }
    await writeBlobToHandle(excelFileHandle.value, blob)
    return true
  }
  if (!allowPicker) return false
  const result = await downloadBlob(blob, filename, { picker: allowPicker })
  markPublicDownloadUsed('excel')
  if (!silent) {
    showNotice(result?.path ? i18nText(`点名表格已保存：${result.path}`, `Check-in workbook saved: ${result.path}`) : i18nText('浏览器已下载点名表格', 'Check-in workbook downloaded by browser.'))
  }
  return true
}

const saveCheckinToServer = async ({ silent = false } = {}) => {
  if (!assertPublicWebAllowed('save')) throw new Error(i18nText('网络版测试限制', 'Web test limit reached.'))
  const response = await fetch(sharedProfileApiPath('/api/checkins'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...sharedProfileAuthHeaders() },
    body: JSON.stringify({
      activityId: currentActivityId.value || 'default',
      activityConfig,
      records: records.value,
      profileStats: getProfileStatsSnapshot(),
      client: {
        url: window.location.href,
        userAgent: navigator.userAgent,
        savedAt: new Date().toISOString()
      }
    })
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data?.error || i18nText(`服务器保存失败：HTTP ${response.status}`, `Server save failed: HTTP ${response.status}`))
  if (!data?.ok) throw new Error(data?.error || i18nText('服务器保存失败', 'Server save failed.'))
  if (isPublicWebVersion.value) {
    markPublicActivityUsed(currentActivityId.value || 'default')
  }
  serverSaveAvailable.value = true
  autoSaveEnabled.value = true
  if (!silent) showNotice(i18nText(`服务器已保存 ${data.recordCount ?? records.value.length} 条记录`, `Server saved ${data.recordCount ?? records.value.length} records.`))
  return data
}

const saveExcelFile = async ({ silent = false, allowPicker = true } = {}) => {
  if (excelSaving.value) return
  if (!allowPicker && !excelFileHandle.value && !serverSaveAvailable.value) return
  excelSaving.value = true
  let serverSaved = false
  let localSaved = false
  try {
    try {
      await saveCheckinToServer({ silent })
      serverSaved = true
    } catch (serverError) {
      if (isPublicWebVersion.value) throw serverError
      if (serverSaveAvailable.value || silent || !allowPicker) throw serverError
    }

    try {
      localSaved = await saveLocalExcelFile({ silent, allowPicker })
    } catch (localError) {
      if (!serverSaved || localError?.name !== 'AbortError') throw localError
    }
    if (!silent) autoSaveEnabled.value = true
    if (!silent && serverSaved && localSaved) showNotice(i18nText('服务器与本地 Excel 已保存', 'Saved to server and local Excel.'))
    else if (!silent && serverSaved) showNotice(i18nText('服务器已保存', 'Saved to server.'))
    else if (!silent && localSaved) showNotice(i18nText('本地 Excel 已保存', 'Local Excel saved.'))
    if (localSaved) {
      sendClientMetric('excel-export-local', {
        localFile: true,
        silent,
        format: 'excel',
        filename: getExcelFilename(),
        activityName: activityConfig.name || getDefaultActivityName()
      })
    }
  } catch (error) {
    if (error?.name !== 'AbortError') {
      console.error(error)
      showNotice(error?.message || i18nText('保存失败，请重试', 'Save failed. Please try again.'))
    }
    throw error
  } finally {
    excelSaving.value = false
  }
}

const openUserManual = () => {
  if (isLocalWebViewShell()) {
    window.location.href = userManualUrl.value
    return
  }
  window.open(userManualUrl.value, '_blank', 'noopener,noreferrer')
}

const toggleLanguage = () => {
  language.value = language.value === 'zh' ? 'en' : 'zh'
  localStorage.setItem(LANGUAGE_KEY, language.value)
  showNotice(t('languageNotice'), 'top')
}

const scheduleAutoSave = () => {
  window.clearTimeout(autoSaveTimer.value)
  if (!autoSaveEnabled.value || (!excelFileHandle.value && !serverSaveAvailable.value)) return
  autoSaveTimer.value = window.setTimeout(() => {
    saveExcelFile({ silent: true, allowPicker: false }).catch(() => {
      autoSaveEnabled.value = false
    })
  }, 900)
}

const toggleAutoSave = async () => {
  if (!autoSaveEnabled.value) {
    window.clearTimeout(autoSaveTimer.value)
    return
  }
  try {
    await saveExcelFile({ allowPicker: true })
  } catch {
    autoSaveEnabled.value = false
  }
}

const createNewActivity = () => {
  if (!assertPublicWebAllowed('new-activity')) return
  persist()
  persistActivityConfig()

  const nextActivityId = crypto.randomUUID()
  currentActivityId.value = nextActivityId
  markPublicActivityUsed(nextActivityId)
  if (isLocalWebViewShell()) {
    localStorage.setItem(LOCAL_ACTIVITY_ID_KEY, nextActivityId)
  } else {
    const nextUrl = new URL(window.location.href)
    nextUrl.searchParams.set('activity', nextActivityId)
    window.history.replaceState(null, '', nextUrl.toString())
  }

  records.value = []
  selectedRecordIds.value = []
  searchText.value = ''
  excelFileHandle.value = null
  serverSaveAvailable.value = false
  autoSaveEnabled.value = false
  window.clearTimeout(autoSaveTimer.value)
  resetForm()
  Object.assign(activityConfig, {
    ...activityConfig,
    name: getDefaultActivityName(),
    serialStart: 1,
    nextSerial: null
  })
  persist()
  persistActivityConfig()
  sendClientMetric('new-activity', {
    action: 'new-activity',
    activityName: activityConfig.name || getDefaultActivityName(),
    registered: hasApprovedProfileAccess.value
  })
  showNotice(i18nText('已新建空白点名日志', 'New blank check-in log created.'))
}

const exportJson = async () => {
  if (!records.value.length) {
    showNotice(i18nText('暂无记录可备份', 'No records to back up.'))
    return
  }
  const blob = new Blob([JSON.stringify(records.value, null, 2)], {
    type: 'application/json;charset=utf-8'
  })
  const result = await downloadBlob(blob, `HAM-checkin-backup-${new Date().toISOString().slice(0, 10)}.json`, { picker: true })
  showNotice(result?.path ? i18nText(`JSON 备份已保存：${result.path}`, `JSON backup saved: ${result.path}`) : i18nText('JSON 备份已导出', 'JSON backup exported.'))
}

const importJson = async (event) => {
  const file = event.target.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    const imported = JSON.parse(text)
    if (!Array.isArray(imported)) throw new Error('invalid')
    const normalized = imported.map((record) => ({
      ...emptyForm(),
      ...record,
      id: record.id || crypto.randomUUID(),
      callsign: normalizeCallsign(record.callsign || ''),
      createdAt: record.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }))
    records.value = assignMissingRecordSerials(
      normalized.filter((record) => record.callsign),
      recordSerialStart.value
    )
    activityConfig.nextSerial = null
    mergeProfiles(records.value.map((record) => ({ ...record, lastCheckinAt: record.time })))
    markProfileDirty(records.value.map((record) => record.callsign))
    scheduleSharedProfileSync()
    showNotice(i18nText('JSON 备份已导入', 'JSON backup imported.'))
  } catch {
    showNotice(i18nText('导入失败，请确认是本软件导出的 JSON 文件', 'Import failed. Please use a JSON file exported by this app.'))
  } finally {
    event.target.value = ''
  }
}

const tableRows = (db, tableName) => {
  const exists = db.exec(`select name from sqlite_master where type='table' and name='${tableName}'`)
  if (!exists.length || !exists[0].values.length) return []
  const result = db.exec(`select * from ${tableName}`)
  if (!result.length) return []
  const columns = result[0].columns
  return result[0].values.map((values) =>
    Object.fromEntries(columns.map((column, index) => [column, values[index]]))
  )
}

const importDb3 = async (event) => {
  const file = event.target.files?.[0]
  if (!file) return

  try {
    const SQL = await initSqlJs({ locateFile: () => sqlWasmUrl })
    const buffer = await file.arrayBuffer()
    const db = new SQL.Database(new Uint8Array(buffer))
    const qsoRows = tableRows(db, 'qsolog')
    const qthRows = tableRows(db, 'qth')
    const importedRecords = qsoRows
      .sort((a, b) => Number(a.ID || 0) - Number(b.ID || 0))
      .map((row) => {
      const rx = row.rst || ''
      const tx = row.rst1 || ''
      const signal = rx || tx ? `RX ${rx || '-'} / TX ${tx || '-'}` : ''
      return {
        id: `legacy-${file.name}-${row.ID || crypto.randomUUID()}`,
        callsign: normalizeCallsign(row.callsign || ''),
        operatorName: '',
        time: parseLegacyTime(row.qsotime),
        qth: row.qth || '',
        device: row.rig || '',
        antenna: row.ant || '',
        power: row.power || '',
        frequency: row.freq || '',
        mode: row.modal || '',
        signal,
        remarks: [row.linetype, row.lineother, row.op ? i18nText(`主控 ${row.op}`, `OP ${row.op}`) : '', row.fwq].filter(Boolean).join(' / '),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
    })

    const qthProfiles = qthRows.map((row) => ({
      callsign: normalizeCallsign(row.callsign || ''),
      qth: row.qth || '',
      updatedAt: new Date().toISOString()
    }))
    const recordProfiles = importedRecords.map((record) => ({
      ...record,
      lastCheckinAt: record.time
    }))

    const profileEntries = [...qthProfiles, ...recordProfiles].filter((profile) => profile.callsign)
    mergeProfiles(profileEntries)
    markProfileDirty(profileEntries.map((profile) => profile.callsign))
    scheduleSharedProfileSync()
    db.close()
    const callsignCount = new Set(profileEntries.map((profile) => profile.callsign).filter(Boolean)).size
    showNotice(i18nText(`已导入 ${importedRecords.length} 条旧库资料，更新 ${callsignCount} 个呼号画像`, `Imported ${importedRecords.length} legacy records and updated ${callsignCount} callsign profiles.`))
  } catch (error) {
    console.error(error)
    showNotice(i18nText('DB3 导入失败，请确认是该点名软件的数据库文件', 'DB3 import failed. Please use a database file from this check-in app.'))
  } finally {
    event.target.value = ''
  }
}

watch(
  records,
  () => {
    scheduleDeferredPersist('records', persist)
    scheduleAutoSave()
  },
  { deep: true }
)
watch(profiles, () => scheduleDeferredPersist('profiles', persistProfiles), { deep: true })
watch(profileSyncConfig, () => scheduleDeferredPersist('profile-sync-config', persistProfileSyncConfig), { deep: true })
watch(fmoConfig, () => scheduleDeferredPersist('fmo-config', persistFmoConfig), { deep: true })
watch(
  activityConfig,
  () => {
    scheduleDeferredPersist('activity-config', persistActivityConfig)
    scheduleAutoSave()
  },
  { deep: true }
)
watch(
  () => activityConfig.controlCallsign,
  () => {
    controlTxInfo.value = null
    lastTopControlCandidateKey.value = ''
    lastMmdvmControlActivityKey.value = ''
  }
)
watch(
  () => fmoConfig.host,
  (host) => {
    if (!/^(wss?|https?):\/\//i.test(String(host || ''))) return
    const nextProtocol = getProtocolFromAddress(host, fmoConfig.protocol)
    if (nextProtocol !== fmoConfig.protocol) fmoConfig.protocol = nextProtocol
  }
)
watch(
  () => [
    fmoConfig.source,
    fmoConfig.host,
    fmoConfig.mmdvmHost,
    fmoConfig.mmdvmTimeslot,
    fmoConfig.hamboxHost,
    fmoConfig.bmTalkgroup,
    fmoConfig.networkTarget,
    fmoConfig.protocol,
    fmoConfig.autoRefresh,
    fmoConfig.fromCallsign,
    fmoConfig.localProxyUrl
  ],
  ([source], [previousSource] = []) => {
    if (previousSource && source !== previousSource) {
      sendClientMetric('monitor-source-change', {
        action: 'source-change',
        source,
        previousSource,
        registered: hasApprovedProfileAccess.value,
        proxyEnabled: isLocalProxyAutoEnabled.value
      })
    }
    if (source === 'ysf' || source === 'dstar') ensureNetworkEndpointSelection()
    window.clearInterval(fmoRefreshTimer.value)
    closeFmoClient()
    restartMonitor({ immediate: Boolean(previousSource && source !== previousSource) })
  }
)
watch(
  () => [isLocalProxyAutoEnabled.value, fmoConfig.localProxyUrl],
  ([enabled]) => {
    if (!enabled) {
      localProxyStatus.value = 'disabled'
      return
    }
    checkLocalProxy({ force: true })
  }
)
watch(
  () => hasApprovedProfileAccess.value,
  (approved) => {
    if (!isPublicWebVersion.value || approved || fmoConfig.source === 'bm' || isBmBackedNetworkSource.value) return
    fmoConfig.source = 'bm'
    showNotice(i18nText('未注册网络版仅支持 BM DMR 监听', 'Trial web version only supports BM DMR monitoring.'), 'top')
  }
)
watch(
  currentProfile,
  (profile) => {
    if (editingId.value) return
    applyProfile(profile)
  }
)
watch(
  () => [form.prefix, form.callsign, profileParticipationCount.value],
  () => {
    if (editingId.value) return
    if (!form.callsign) {
      if (form.remarks === FIRST_TIME_REMARK) form.remarks = ''
      return
    }
    if (!profileParticipationCount.value && !currentProfile.value) {
      if (!form.remarks) form.remarks = FIRST_TIME_REMARK
      return
    }
    if (form.remarks === FIRST_TIME_REMARK) form.remarks = ''
  }
)

onMounted(async () => {
  if (isBootingLocalWebViewShell() || isPublicWebVersion.value) {
    watch(dmrIds, ids => dmrClient.lookup(ids ? ids.split(',') : []), { immediate: true })
  }
  if (isTauri() || isBootingLocalWebViewShell() || window.location.protocol === 'file:') checkAppUpdate()
  loadPublicSession()
  loadActivityConfig()
  loadRecords()
  loadProfileSyncConfig()
  loadDirtyProfiles()
  loadProfiles()
  enableLocalBaseProfilesForTesting()
  if (!isReadOnlyBaseProfileMode() && profileSyncConfig.enabled) syncSharedProfiles({ silent: true })
  loadFmoConfig()
  await loadYsfReflectors()
  publicSessionTimer.value = window.setInterval(() => {
    if (isPublicWebVersion.value) publicElapsedMs.value = Date.now() - publicSession.startedAt
  }, 1000)
  profileSyncTimer.value = window.setInterval(() => {
    if (profileSyncConfig.enabled) syncSharedProfiles({ silent: true })
  }, 10 * 60 * 1000)
  systemClockTimer.value = window.setInterval(() => {
    systemClock.value = new Date()
  }, 1000)
  sendClientMetric('app-start')
  sendClientMetric('app-version-check')
  clientTelemetryTimer.value = window.setInterval(() => {
    sendClientMetric('app-active')
  }, 10 * 60 * 1000)
  startFmoAutoRefresh()
})

onUnmounted(() => {
  clearTimeout(updateRetryTimer)
  dmrClient.stop()
  window.clearInterval(fmoRefreshTimer.value)
  window.clearInterval(publicSessionTimer.value)
  window.clearInterval(profileSyncTimer.value)
  window.clearTimeout(monitorRestartTimer.value)
  window.clearTimeout(controlTxClearTimer.value)
  window.clearTimeout(autoSaveTimer.value)
  window.clearTimeout(profileSyncDebounceTimer.value)
  window.clearTimeout(autocompleteState.closeTimer)
  deferredPersistTimers.forEach((timer) => window.clearTimeout(timer))
  deferredPersistTimers.clear()
  window.clearInterval(systemClockTimer.value)
  window.clearInterval(clientTelemetryTimer.value)
  closeFmoClient()
})
</script>

<template>
  <main class="app-shell" :class="{ 'has-public-bar': isPublicWebVersion, 'has-update-bar': !!availableUpdate }">
    <div v-if="availableUpdate" class="public-limit-bar">发现新版 {{ availableUpdate.version }}　<button v-if="availableUpdate.downloadAndInstall" :disabled="updateInstalling" @click="updateConfirmOpen = true">下载并安装</button>　<a href="https://app.bh1jss.net/#checkin-downloads" target="_blank" rel="noopener noreferrer">官方下载</a>　<span>{{ updateStatus }}</span>　<button :disabled="updateInstalling" @click="availableUpdate = null">稍后</button></div>
    <div v-if="isPublicWebVersion" class="public-limit-bar">
      <span>{{ publicWebTopText }}</span>
      <a
        v-if="needsBrowserBridgeSetup"
        :href="browserBridgeDownloadUrl"
        target="_blank"
        rel="noopener"
      >
        {{ t('localProxySetup') }}
      </a>
      <button v-if="needsBrowserBridgeSetup" type="button" @click="browserBridgeGuideOpen = true">
        {{ t('browserBridgeInstallGuide') }}
      </button>
      <button v-else type="button" @click="desktopDownloadOpen = true">{{ t('localVersionContact') }}</button>
    </div>
    <section class="activity-band">
      <div class="brand-block">
        <div class="brand-mark" aria-hidden="true">
          <Radio :size="26" />
        </div>
        <div>
          <p class="eyebrow">HAM Net Check-in</p>
          <h1>{{ t('appTitle') }}</h1>
          <p class="system-clock">{{ formatSystemClock(systemClock) }}</p>
        </div>
      </div>

      <button
        type="button"
        class="record-counter"
        :title="t('setRecordedTitle')"
        @click="openSerialEditor"
      >
        <span class="recorded-count">{{ t('recorded') }} {{ displayedRecordedCount }}</span>
        <em>{{ t('nextRecord') }}</em>
        <strong class="next-record-serial">{{ nextRecordSerial }}</strong>
      </button>

      <div class="activity-fields">
        <label class="field">
          <span>{{ t('activityName') }}</span>
          <input v-model="activityConfig.name" />
        </label>
        <label class="field">
          <span>{{ t('controlCallsign') }}</span>
          <input v-model="activityConfig.controlCallsign" placeholder="BH1JSS" />
        </label>
        <label class="field">
          <span>{{ t('controlQth') }}</span>
          <input v-model="activityConfig.controlQth" :placeholder="t('controlQthPlaceholder')" />
        </label>
        <label class="field">
          <span>{{ t('controlDevice') }}</span>
          <input v-model="activityConfig.controlDevice" :placeholder="t('controlDevicePlaceholder')" />
        </label>
        <label class="field">
          <span>{{ t('controlAntenna') }}</span>
          <input v-model="activityConfig.controlAntenna" :placeholder="t('controlAntennaPlaceholder')" />
        </label>
        <label class="field">
          <span>{{ t('controlPower') }}</span>
          <input v-model="activityConfig.controlPower" :placeholder="t('controlPowerPlaceholder')" />
        </label>
      </div>

      <div class="activity-actions">
        <div class="corner-actions" :aria-label="t('switchLanguage')">
          <button
            type="button"
            class="corner-button manual-button"
            :title="t('openManual')"
            :aria-label="t('openManual')"
            @click="openUserManual"
          >
            <BookOpen :size="17" />
          </button>
          <button
            v-if="isPublicWebVersion"
            type="button"
            class="corner-button bridge-button"
            :class="{ connected: localProxyStatus === 'connected', checking: localProxyStatus === 'checking' }"
            :title="browserBridgeButtonTitle"
            :aria-label="browserBridgeButtonTitle"
            @click="browserBridgeGuideOpen = true"
          >
            <Wifi :size="15" />
            <span>{{ t('browserBridgeButton') }}</span>
          </button>
          <button
            type="button"
            class="corner-button language-button"
            :title="t('switchLanguage')"
            :aria-label="t('switchLanguage')"
            @click="toggleLanguage"
          >
            <Languages :size="17" />
          </button>
        </div>
        <button
          type="button"
          class="tool-button"
          :disabled="excelSaving"
          :title="t('saveCurrent')"
          @click="saveExcelFile()"
        >
          <Save :size="18" />
          <span>{{ excelSaving ? t('saving') : t('save') }}</span>
        </button>
        <label class="autosave-toggle">
          <input v-model="autoSaveEnabled" type="checkbox" @change="toggleAutoSave" />
          <span>{{ t('autoSave') }}</span>
        </label>
        <button type="button" class="tool-button" :title="t('newActivity')" @click="createNewActivity">
          <FilePlus2 :size="18" />
          <span>{{ t('newActivity') }}</span>
        </button>
      </div>
    </section>

    <section class="workspace-grid">
      <section class="left-workbench">
        <form class="entry-panel" @submit.prevent="submitRecord">
          <div v-if="editingId" class="panel-heading">
            <h2>{{ t('editRecord') }}</h2>
            <button v-if="editingId" type="button" class="icon-button" :title="t('cancelEdit')" @click="resetForm">
              <RotateCcw :size="18" />
            </button>
          </div>

          <div class="callsign-row">
            <label class="field prefix-field">
              <span>{{ t('prefix') }}</span>
              <div class="clearable-input">
                <input
                  v-model="form.prefix"
                  autocomplete="off"
                  :placeholder="t('number')"
                  inputmode="numeric"
                  @input="handleCallsignInput($event, form, 'prefix')"
                  @compositionend="handleCallsignCompositionEnd(form, 'prefix')"
                  @blur="form.prefix = normalizePrefix(form.prefix)"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.prefix"
                  :title="t('clearPrefix')"
                  @click="clearField(form, 'prefix')"
                >
                  X
                </button>
              </div>
            </label>
            <label class="field call-field">
              <span>{{ t('callsignRequired') }}</span>
              <div class="clearable-input">
                <input
                  v-model="form.callsign"
                  list="callsign-options"
                  placeholder="BH1ABC"
                  autocomplete="off"
                  autocapitalize="characters"
                  spellcheck="false"
                  @input="handleCallsignInput($event, form, 'callsign')"
                  @compositionend="handleCallsignCompositionEnd(form, 'callsign')"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.callsign"
                  :title="t('clearCallsign')"
                  @click="clearCallsignField(form)"
                >
                  X
                </button>
              </div>
              <datalist id="callsign-options">
                <option v-for="callsign in callsignSuggestions" :key="callsign" :value="callsign" />
              </datalist>
            </label>
            <div class="entry-sync-row">
              <label class="profile-sync-control">
                <input v-model="profileSyncConfig.enabled" type="checkbox" @change="toggleProfileSync" />
                <span>{{ profileSyncLabel }}</span>
              </label>
              <button
                type="button"
                class="profile-sync-button"
                :disabled="profileSyncBusy || !profileSyncConfig.enabled || !hasProfileSyncRegistration"
                @click="syncSharedProfiles({ silent: false })"
              >
                {{ profileSyncBusy ? t('syncing') : t('sync') }}
              </button>
              <button
                type="button"
                class="profile-sync-button profile-register-button"
                @click="profileRegistrationOpen = true"
              >
                {{ t('register') }}
              </button>
              <span v-if="profileSyncStatus" class="profile-sync-status">{{ profileSyncStatus }}</span>
            </div>
          </div>

        <div class="inline-featured-grid">
          <div class="inline-featured-head">
            <span>{{ t('waitingConfirm') }}</span>
            <button
              type="button"
              class="inline-featured-clear"
              :disabled="!featuredFmoCandidates.length"
              :title="t('clearWaitingConfirm')"
              @click="clearStagedFmoCandidates"
            >
              X
            </button>
          </div>
          <div
            v-for="candidate in featuredFmoCandidates"
            :key="candidate.id"
            class="inline-featured-card"
            :class="{ live: candidate.isSpeaking }"
            role="button"
            tabindex="0"
            :aria-label="i18nText('双击卡片录入', 'Double-click card to enter')"
            :title="i18nText('双击卡片录入', 'Double-click card to enter')"
            @dblclick="commitStagedFmoCandidate(candidate)"
            @keydown.enter.prevent="commitStagedFmoCandidate(candidate)"
            @keydown.space.prevent="commitStagedFmoCandidate(candidate)"
          >
            <strong>{{ candidate.displayCallsign || candidate.callsign }}</strong><small v-if="candidate.dmrId"> · ID {{ candidate.dmrId }}</small>
            <span>{{ candidate.qth || candidate.grid || '-' }}<small v-if="candidate.locationSource === 'APRS 最近位置'"> · APRS 最近位置</small></span>
            <small v-if="getSessionRecordCountForCallsign(candidate.callsign)">{{ i18nText('本次已记录', 'Logged now') }}</small>
            <em class="inline-featured-tooltip">{{ i18nText('双击卡片录入', 'Double-click card to enter') }}</em>
            <button
              type="button"
              class="inline-featured-card-remove"
              :title="`${t('clearField')} ${candidate.callsign}`"
              @click.stop="removeStagedFmoCandidate(candidate)"
            >
              X
            </button>
          </div>
          <div v-if="!featuredFmoCandidates.length" class="inline-featured-empty">{{ t('waitingConfirmEmpty') }}</div>
        </div>

          <div class="status-lines">
            <p v-if="recordStatusText">{{ recordStatusText }}</p>
          </div>

          <div class="field-row">
            <label class="field">
              <span>QTH</span>
              <div class="clearable-input">
                <input
                  v-model="form.qth"
                  :placeholder="t('qthPlaceholder')"
                  autocomplete="off"
                  :aria-controls="autocompleteLabelId('form', 'qth')"
                  @focus="openAutocomplete('form', 'qth')"
                  @input="openAutocomplete('form', 'qth')"
                  @keydown="handleAutocompleteKeydown($event, 'form', 'qth')"
                  @blur="closeAutocompleteSoon"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.qth"
                  :title="`${t('clearField')} QTH`"
                  @click="clearField(form, 'qth')"
                >
                  X
                </button>
                <ul
                  v-if="autocompleteOptions('form', 'qth').length"
                  :id="autocompleteLabelId('form', 'qth')"
                  class="autocomplete-menu"
                >
                  <li
                    v-for="(value, index) in autocompleteOptions('form', 'qth')"
                    :key="value"
                    :class="{ active: autocompleteState.activeIndex === index }"
                    @mousedown.prevent="chooseAutocompleteValue('form', 'qth', value)"
                  >
                    {{ value }}
                  </li>
                </ul>
              </div>
            </label>
            <label class="field">
              <span>{{ t('deviceName') }}</span>
              <div class="clearable-input">
                <input
                  v-model="form.device"
                  :placeholder="t('devicePlaceholder')"
                  autocomplete="off"
                  :aria-controls="autocompleteLabelId('form', 'device')"
                  @focus="openAutocomplete('form', 'device')"
                  @input="openAutocomplete('form', 'device')"
                  @keydown="handleAutocompleteKeydown($event, 'form', 'device')"
                  @blur="closeAutocompleteSoon"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.device"
                  :title="`${t('clearField')} ${t('device')}`"
                  @click="clearField(form, 'device')"
                >
                  X
                </button>
                <ul
                  v-if="autocompleteOptions('form', 'device').length"
                  :id="autocompleteLabelId('form', 'device')"
                  class="autocomplete-menu"
                >
                  <li
                    v-for="(value, index) in autocompleteOptions('form', 'device')"
                    :key="value"
                    :class="{ active: autocompleteState.activeIndex === index }"
                    @mousedown.prevent="chooseAutocompleteValue('form', 'device', value)"
                  >
                    {{ value }}
                  </li>
                </ul>
              </div>
            </label>
          </div>
          <div class="field-row compact">
            <label class="field">
              <span>{{ t('mode') }}</span>
              <div class="clearable-input">
                <input
                  v-model="form.mode"
                  placeholder="FM / DMR"
                  autocomplete="off"
                  :aria-controls="autocompleteLabelId('form', 'mode')"
                  @focus="openAutocomplete('form', 'mode')"
                  @input="openAutocomplete('form', 'mode')"
                  @keydown="handleAutocompleteKeydown($event, 'form', 'mode')"
                  @blur="closeAutocompleteSoon"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.mode"
                  :title="`${t('clearField')} ${t('mode')}`"
                  @click="clearField(form, 'mode')"
                >
                  X
                </button>
                <ul
                  v-if="autocompleteOptions('form', 'mode').length"
                  :id="autocompleteLabelId('form', 'mode')"
                  class="autocomplete-menu open-upward"
                >
                  <li
                    v-for="(value, index) in autocompleteOptions('form', 'mode')"
                    :key="value"
                    :class="{ active: autocompleteState.activeIndex === index }"
                    @mousedown.prevent="chooseAutocompleteValue('form', 'mode', value)"
                  >
                    {{ value }}
                  </li>
                </ul>
              </div>
            </label>
            <label class="field">
              <span>{{ t('power') }}</span>
              <div class="clearable-input">
                <input
                  v-model="form.power"
                  placeholder="L / 25W"
                  autocomplete="off"
                  :aria-controls="autocompleteLabelId('form', 'power')"
                  @focus="openAutocomplete('form', 'power')"
                  @input="openAutocomplete('form', 'power')"
                  @keydown="handleAutocompleteKeydown($event, 'form', 'power')"
                  @blur="closeAutocompleteSoon"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.power"
                  :title="`${t('clearField')} ${t('power')}`"
                  @click="clearField(form, 'power')"
                >
                  X
                </button>
                <ul
                  v-if="autocompleteOptions('form', 'power').length"
                  :id="autocompleteLabelId('form', 'power')"
                  class="autocomplete-menu open-upward"
                >
                  <li
                    v-for="(value, index) in autocompleteOptions('form', 'power')"
                    :key="value"
                    :class="{ active: autocompleteState.activeIndex === index }"
                    @mousedown.prevent="chooseAutocompleteValue('form', 'power', value)"
                  >
                    {{ value }}
                  </li>
                </ul>
              </div>
            </label>
            <label class="field">
              <span>{{ t('signal') }}</span>
              <div class="clearable-input">
                <input
                  v-model="form.signal"
                  placeholder="59"
                  autocomplete="off"
                  :aria-controls="autocompleteLabelId('form', 'signal')"
                  @focus="openAutocomplete('form', 'signal')"
                  @input="openAutocomplete('form', 'signal')"
                  @keydown="handleAutocompleteKeydown($event, 'form', 'signal')"
                  @blur="closeAutocompleteSoon"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.signal"
                  :title="`${t('clearField')} ${t('signal')}`"
                  @click="clearField(form, 'signal')"
                >
                  X
                </button>
                <ul
                  v-if="autocompleteOptions('form', 'signal').length"
                  :id="autocompleteLabelId('form', 'signal')"
                  class="autocomplete-menu open-upward"
                >
                  <li
                    v-for="(value, index) in autocompleteOptions('form', 'signal')"
                    :key="value"
                    :class="{ active: autocompleteState.activeIndex === index }"
                    @mousedown.prevent="chooseAutocompleteValue('form', 'signal', value)"
                  >
                    {{ value }}
                  </li>
                </ul>
              </div>
            </label>
          </div>
          <div class="remark-action-row">
            <label class="field">
              <span>{{ t('antenna') }}</span>
              <div class="clearable-input">
                <input
                  v-model="form.antenna"
                  :placeholder="t('antennaPlaceholder')"
                  autocomplete="off"
                  :aria-controls="autocompleteLabelId('form', 'antenna')"
                  @focus="openAutocomplete('form', 'antenna')"
                  @input="openAutocomplete('form', 'antenna')"
                  @keydown="handleAutocompleteKeydown($event, 'form', 'antenna')"
                  @blur="closeAutocompleteSoon"
                />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.antenna"
                  :title="`${t('clearField')} ${t('antenna')}`"
                  @click="clearField(form, 'antenna')"
                >
                  X
                </button>
                <ul
                  v-if="autocompleteOptions('form', 'antenna').length"
                  :id="autocompleteLabelId('form', 'antenna')"
                  class="autocomplete-menu open-upward"
                >
                  <li
                    v-for="(value, index) in autocompleteOptions('form', 'antenna')"
                    :key="value"
                    :class="{ active: autocompleteState.activeIndex === index }"
                    @mousedown.prevent="chooseAutocompleteValue('form', 'antenna', value)"
                  >
                    {{ value }}
                  </li>
                </ul>
              </div>
            </label>
            <label class="field">
              <span>{{ t('remarks') }}</span>
              <div class="clearable-input">
                <input v-model="form.remarks" :placeholder="t('remarksPlaceholder')" />
                <button
                  type="button"
                  class="input-clear-button"
                  :disabled="!form.remarks"
                  :title="`${t('clearField')} ${t('remarks')}`"
                  @click="clearField(form, 'remarks')"
                >
                  X
                </button>
              </div>
            </label>
            <button class="primary-action" type="submit">
              <Save v-if="editingId" :size="18" />
              <Plus v-else :size="18" />
              {{ editingId ? t('saveChanges') : t('addRecord') }}
            </button>
          </div>
        </form>

        <section class="log-panel">
          <div class="toolbar">
            <label class="search-box">
              <Search :size="18" />
              <input v-model="searchText" :placeholder="t('searchRecords')" />
              <button
                type="button"
                class="input-clear-button search-clear-button"
                :disabled="!searchText"
                :title="t('clearSearch')"
                @click="searchText = ''"
              >
                X
              </button>
            </label>
            <div class="toolbar-actions">
              <button type="button" class="tool-button" :title="t('exportExcel')" @click="openExcelColumnSelector">
                <FileSpreadsheet :size="18" />
                <span>Excel</span>
              </button>
              <button type="button" class="tool-button" :title="t('exportAdif')" @click="exportAdif">
                <Download :size="18" />
                <span>ADIF</span>
              </button>
              <button type="button" class="tool-button" :title="t('selectAll')" @click="toggleAllFilteredRecords">
                <span>{{ allFilteredSelected ? t('cancelSelect') : t('selectAll') }}</span>
              </button>
              <button type="button" class="icon-button danger" :title="t('deleteSelected')" @click="removeSelectedRecords">
                <Trash2 :size="18" />
              </button>
              <input ref="fileInput" class="hidden-input" type="file" accept="application/json" @change="importJson" />
              <input ref="dbFileInput" class="hidden-input" type="file" accept=".db3,.sqlite,.sqlite3" @change="importDb3" />
              <input
                ref="profileKeyFileInput"
                class="hidden-input"
                type="file"
                accept="application/json,.json"
                @change="importProfileKey"
              />
            </div>
          </div>

          <div class="table-wrap log-table-wrap">
            <table class="log-table">
              <colgroup>
                <col class="drag-col" />
                <col class="serial-col" />
                <col class="callsign-col" />
                <col class="time-col" />
                <col class="qth-col" />
                <col class="device-col" />
                <col class="antenna-col" />
                <col class="power-col" />
                <col class="mode-col" />
                <col class="select-col" />
              </colgroup>
              <thead>
                <tr>
                  <th :title="i18nText('拖动调整顺序', 'Drag to reorder')"></th>
                  <th>{{ t('serial') }}</th>
                  <th>{{ t('callsign') }}</th>
                  <th>{{ t('time') }}</th>
                  <th>QTH</th>
                  <th>{{ t('device') }}</th>
                  <th>{{ t('antenna') }}</th>
                  <th>{{ t('power') }}</th>
                  <th>{{ t('mode') }}</th>
                  <th>{{ t('selected') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(record, index) in filteredRecords"
                  :key="record.id"
                  class="editable-row"
                  :class="{ 'drag-target': dragOverRecordId === record.id }"
                  :title="i18nText('点击修改记录', 'Click to edit record')"
                  @dragover.prevent="markRecordDragTarget(record)"
                  @drop.prevent.stop="dropRecordAt(record)"
                  @click="openRecordEditor(record)"
                >
                  <td class="drag-cell">
                    <button
                      type="button"
                      class="drag-handle"
                      draggable="true"
                      :title="i18nText('拖动调整顺序', 'Drag to reorder')"
                      :aria-label="i18nText(`拖动第 ${getDisplaySerial(record)} 条记录`, `Drag record ${getDisplaySerial(record)}`)"
                      @click.stop
                      @dragstart.stop="startRecordDrag($event, record)"
                      @dragend="finishRecordDrag"
                    >
                      <GripVertical :size="16" />
                    </button>
                  </td>
                  <td>{{ getDisplaySerial(record) }}</td>
                  <td><strong class="callsign">{{ record.callsign }}</strong></td>
                  <td>{{ formatClock(record.time) }}</td>
                  <td>{{ record.qth || '-' }}</td>
                  <td>{{ record.device || '-' }}</td>
                  <td>{{ record.antenna || '-' }}</td>
                  <td>{{ record.power || '-' }}</td>
                  <td :title="record.mode || '-'">{{ record.mode || '-' }}</td>
                  <td>
                    <input
                      v-model="selectedRecordIds"
                      type="checkbox"
                      :value="record.id"
                      @click.stop
                    />
                  </td>
                </tr>
                <tr v-if="!filteredRecords.length">
                  <td colspan="10" class="empty-state">{{ t('noRecords') }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </section>

      <section class="right-workbench">
        <section class="fmo-workbench">
          <div class="fmo-topbar">
            <div>
              <h2>{{ currentRelayName }}</h2>
              <p>{{ fmoStatus }}</p>
            </div>
            <div
              class="fmo-config"
              :class="{ compact: fmoConfig.source !== 'fmo', 'has-timeslot': fmoConfig.source === 'mmdvm' }"
            >
              <label v-if="fmoConfig.source === 'mmdvm'" class="field timeslot-field">
                <span>{{ t('mmdvmTimeslot') }}</span>
                <select v-model="fmoConfig.mmdvmTimeslot">
                  <option value="all">{{ t('mmdvmTimeslotAll') }}</option>
                  <option value="TS1">TS1</option>
                  <option value="TS2">TS2</option>
                </select>
              </label>
              <label class="field source-field">
                <span>{{ t('monitorSource') }}</span>
                <select
                  :value="fmoConfig.source"
                  @change="changeMonitorSource"
                >
                  <option
                    v-for="source in monitorSourceOptions"
                    :key="source.value"
                    :value="source.value"
                  >
                    {{ monitorSourceOptionLabel(source) }}
                  </option>
                </select>
              </label>
              <label class="field">
                <span>{{ sourceFieldLabel(currentMonitorSource) }}</span>
                <div v-if="fmoConfig.source === 'mmdvm'" class="clearable-input">
                  <input
                    v-model="fmoConfig.mmdvmHost"
                    :placeholder="sourcePlaceholder(currentMonitorSource)"
                  />
                  <button
                    type="button"
                    class="input-clear-button"
                    :disabled="!fmoConfig.mmdvmHost"
                    :title="`${t('clearField')} MMDVM`"
                    @click="clearField(fmoConfig, 'mmdvmHost')"
                  >
                    X
                  </button>
                </div>
                <div v-else-if="fmoConfig.source === 'hambox'" class="clearable-input">
                  <input
                    v-model="fmoConfig.hamboxHost"
                    :placeholder="sourcePlaceholder(currentMonitorSource)"
                  />
                  <button
                    type="button"
                    class="input-clear-button"
                    :disabled="!fmoConfig.hamboxHost"
                    :title="`${t('clearField')} HAMBOX`"
                    @click="clearField(fmoConfig, 'hamboxHost')"
                  >
                    X
                  </button>
                </div>
                <div v-else-if="fmoConfig.source === 'bm'" class="clearable-input">
                  <input
                    v-model="fmoConfig.bmTalkgroup"
                    inputmode="numeric"
                    :placeholder="sourcePlaceholder(currentMonitorSource)"
                  />
                  <button
                    type="button"
                    class="input-clear-button"
                    :disabled="!fmoConfig.bmTalkgroup"
                    :title="`${t('clearField')} BM TG`"
                    @click="clearField(fmoConfig, 'bmTalkgroup')"
                  >
                    X
                  </button>
                </div>
                <select
                  v-else-if="networkEndpointOptions.length"
                  v-model="fmoConfig.networkTarget"
                >
                  <option
                    v-for="endpoint in networkEndpointOptions"
                    :key="endpoint.value"
                    :value="endpoint.value"
                  >
                    {{ endpoint.label }}
                  </option>
                </select>
                <input
                  v-else-if="currentMonitorSource.addressKind === 'network' || currentMonitorSource.addressKind === 'placeholder'"
                  :value="sourcePlaceholder(currentMonitorSource)"
                  :placeholder="sourcePlaceholder(currentMonitorSource)"
                  readonly
                />
                <div v-else class="clearable-input">
                  <input v-model="fmoConfig.host" :placeholder="sourcePlaceholder(currentMonitorSource)" />
                  <button
                    type="button"
                    class="input-clear-button"
                    :disabled="!fmoConfig.host"
                    :title="`${t('clearField')} FMO`"
                    @click="clearField(fmoConfig, 'host')"
                  >
                    X
                  </button>
                </div>
              </label>
              <label v-if="fmoConfig.source === 'fmo'" class="field protocol-field">
                <span>{{ t('protocol') }}</span>
                <select v-model="fmoConfig.protocol">
                  <option value="ws">ws</option>
                  <option value="wss">wss</option>
                </select>
              </label>
              <label class="toggle-field">
                <input v-model="fmoConfig.autoRefresh" type="checkbox" />
                <span>{{ t('auto') }}</span>
              </label>
              <button
                type="button"
                class="tool-button"
                :disabled="fmoRefreshing"
                :title="
                  fmoConfig.source === 'mmdvm'
                    ? i18nText('刷新 MMDVM Last Heard', 'Refresh MMDVM Last Heard')
                    : fmoConfig.source === 'hambox'
                      ? i18nText('刷新 HAMBOX Last Heard', 'Refresh HAMBOX Last Heard')
                    : fmoConfig.source === 'bm'
                      ? i18nText('刷新 BrandMeister Last Heard', 'Refresh BrandMeister Last Heard')
                      : currentMonitorSource.addressKind === 'network'
                        ? i18nText(`准备接入 ${currentMonitorSource.label} 网络监听`, `Preparing ${sourceDisplayName(currentMonitorSource)} network monitoring`)
                        : i18nText('刷新 FMO 候选', 'Refresh FMO candidates')
                "
                @click="refreshMonitorCandidates"
              >
                <RefreshCw :size="18" :class="{ spinning: fmoRefreshing }" />
                <span>{{ t('refresh') }}</span>
              </button>
            </div>
          </div>
          <div class="fmo-list-wrap">
            <p
              v-if="fmoAddressWarning"
              class="fmo-inline-warning"
              :class="{ 'dashboard-latency-warning': ['ysf', 'dstar'].includes(fmoConfig.source) }"
              :title="fmoAddressWarning"
            >
              {{ fmoAddressWarning }}
            </p>
            <table class="fmo-list">
              <colgroup>
                <col class="callsign-col" />
                <col class="time-col" />
                <col class="qth-col" />
                <col class="device-col" />
                <col class="power-col" />
                <col class="mode-col" />
              </colgroup>
              <thead>
                <tr>
                  <th>{{ t('callsign') }}</th>
                  <th>{{ t('time') }}</th>
                  <th>QTH</th>
                  <th>{{ t('deviceName') }}</th>
                  <th>{{ t('power') }}</th>
                  <th>{{ t('mode') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="candidate in recentFmoCandidates"
                  :key="candidate.id"
                  :class="{ live: candidate.isSpeaking, promoted: promotedFmoCandidates.some((item) => item.id === candidate.id) }"
                  @click="stageFmoCandidate(candidate)"
                >
                  <td><strong class="callsign">{{ candidate.displayCallsign || candidate.callsign }}</strong><small v-if="candidate.dmrId"> · ID {{ candidate.dmrId }}</small></td>
                  <td>{{ formatFullDateTime(candidate.time) }}</td>
                  <td>{{ candidate.qth || candidate.grid || '-' }}<small v-if="candidate.locationSource === 'APRS 最近位置'"> · APRS 最近位置</small></td>
                  <td>{{ candidate.device || '-' }}</td>
                  <td>{{ candidate.power || '-' }}</td>
                  <td :title="candidate.mode || '-'">{{ candidate.mode || '-' }}</td>
                </tr>
                <tr v-if="!recentFmoCandidates.length">
                  <td colspan="6" class="empty-state">{{ t('noRecentQso') }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <div class="control-tx-strip" :class="{ active: controlTxInfo?.isSpeaking }">
          <span>{{ t('controlTx') }}</span>
          <strong>{{ controlTxInfo?.callsign || normalizeCallsign(activityConfig.controlCallsign) || '-' }}</strong>
          <em v-if="controlTxInfo">
            <template v-if="controlTxInfo.isSpeaking">{{ t('transmitting') }}</template>
            {{ formatClock(controlTxInfo.time) }}
            {{ controlTxInfo.source }}
            {{ controlTxInfo.relayName }}
            {{ controlTxInfo.mode }}
          </em>
          <em v-else>{{ t('waitingControl') }}</em>
        </div>
      </section>
    </section>

    <div v-if="updateConfirmOpen" class="modal-backdrop" @click.self="updateConfirmOpen = false">
      <section class="record-modal" role="dialog" aria-modal="true" aria-labelledby="update-confirm-title">
        <h2 id="update-confirm-title">安装更新</h2>
        <p>安装更新需要退出软件。请先保存当前点名记录，确认后开始下载并安装。原有点名记录、配置和资料库授权将保留。</p>
        <div class="serial-modal-actions">
          <button class="tool-button" @click="updateConfirmOpen = false">取消</button>
          <button class="primary-action" @click="installAppUpdate">确认下载并安装</button>
        </div>
      </section>
    </div>

    <div v-if="serialEditorOpen" class="modal-backdrop serial-editor-backdrop" @click.self="closeSerialEditor">
      <form class="serial-modal" @submit.prevent="applySerialEditor">
        <div class="modal-head">
          <h2>{{ t('setRecordedCount') }}</h2>
          <button type="button" class="icon-button" :title="t('close')" @click="closeSerialEditor">X</button>
        </div>
        <label class="field">
          <span>{{ t('recordedCount') }}</span>
          <input
            v-model="serialEditorDraft"
            type="number"
            min="0"
            step="1"
            inputmode="numeric"
            autofocus
          />
        </label>
        <p class="modal-hint">{{ t('serialHint') }}</p>
        <div class="serial-modal-actions">
          <button type="button" class="tool-button" @click="closeSerialEditor">{{ t('cancel') }}</button>
          <button type="submit" class="primary-action">{{ t('saveSetting') }}</button>
        </div>
      </form>
    </div>

    <div
      v-if="excelColumnSelectorOpen"
      class="modal-backdrop"
      @click.self="closeExcelColumnSelector"
    >
      <form class="serial-modal excel-column-modal" @submit.prevent="confirmManualExcelExport">
        <div class="modal-head">
          <h2>{{ t('excelColumnsTitle') }}</h2>
          <button type="button" class="icon-button" :title="t('close')" @click="closeExcelColumnSelector">X</button>
        </div>
        <div class="excel-column-options">
          <label><input v-model="manualExcelColumns.antenna" type="checkbox" /> {{ t('antenna') }}</label>
          <label><input v-model="manualExcelColumns.power" type="checkbox" /> {{ t('power') }}</label>
          <label><input v-model="manualExcelColumns.mode" type="checkbox" /> {{ t('mode') }}</label>
        </div>
        <p class="modal-hint">{{ t('excelColumnsHint') }}</p>
        <div class="serial-modal-actions">
          <button type="button" class="tool-button" @click="closeExcelColumnSelector">{{ t('cancel') }}</button>
          <button type="submit" class="primary-action">{{ t('exportNow') }}</button>
        </div>
      </form>
    </div>

    <div v-if="authorQrOpen" class="modal-backdrop compact-modal" @click.self="authorQrOpen = false">
      <div class="author-qr-modal">
        <div class="modal-head">
          <h2>{{ authorQrTitle }}</h2>
          <button type="button" class="icon-button" :title="t('close')" @click="authorQrOpen = false">X</button>
        </div>
        <img :src="authorQrCodeUrl" :alt="i18nText('作者微信二维码', 'Author WeChat QR code')" />
        <p>{{ authorQrHint }}</p>
      </div>
    </div>

    <div v-if="desktopDownloadOpen" class="modal-backdrop compact-modal" @click.self="desktopDownloadOpen = false">
      <div class="desktop-download-modal">
        <div class="modal-head">
          <h2>{{ t('desktopDownloadTitle') }}</h2>
          <button type="button" class="icon-button" :title="t('close')" @click="desktopDownloadOpen = false">X</button>
        </div>
        <p class="modal-hint">{{ t('desktopDownloadHint') }}</p>
        <div class="desktop-download-links">
          <a
            v-for="link in desktopDownloadLinks"
            :key="link.href"
            class="desktop-download-link"
            :href="link.href"
            target="_blank"
            rel="noopener"
          >
            {{ link.label }}
          </a>
        </div>
      </div>
    </div>

    <div v-if="browserBridgeGuideOpen" class="modal-backdrop compact-modal" @click.self="browserBridgeGuideOpen = false">
      <div class="desktop-download-modal browser-bridge-guide">
        <div class="modal-head">
          <h2>{{ t('browserBridgeInstallGuide') }}</h2>
          <button type="button" class="icon-button" :title="t('close')" @click="browserBridgeGuideOpen = false">X</button>
        </div>
        <ol>
          <li>{{ i18nText('下载并解压浏览器插件包。', 'Download and unzip the browser extension package.') }}</li>
          <li>{{ i18nText('打开 Chrome/Edge 的扩展程序页面，并启用开发者模式。', 'Open the Chrome/Edge extensions page and enable Developer mode.') }}</li>
          <li>{{ i18nText('点击“加载已解压的扩展程序”，选择 ham-local-device-bridge 文件夹。', 'Click “Load unpacked” and select the ham-local-device-bridge folder.') }}</li>
          <li>{{ i18nText('刷新本网页；状态显示“插件已连接”后即可读取本地设备。', 'Refresh this page. When the status says “Extension connected”, local device access is ready.') }}</li>
        </ol>
        <div class="desktop-download-links">
          <a class="desktop-download-link" :href="browserBridgeDownloadUrl" target="_blank" rel="noopener">
            {{ t('desktopDownloadBrowserBridge') }}
          </a>
        </div>
      </div>
    </div>

    <div v-if="profileRegistrationOpen" class="modal-backdrop" @click.self="profileRegistrationOpen = false">
      <div class="profile-registration-modal">
        <div class="modal-head">
          <h2>{{ t('sharedProfileRegister') }}</h2>
          <button type="button" class="icon-button" :title="t('close')" @click="profileRegistrationOpen = false">X</button>
        </div>
        <div class="field-row">
          <label class="field">
            <span>{{ t('registrationCallsign') }}</span>
            <input
              v-model="profileSyncConfig.registrationCallsign"
              autocomplete="off"
              placeholder="BH1JSS"
              @input="handleCallsignInput($event, profileSyncConfig, 'registrationCallsign')"
              @compositionend="handleCallsignCompositionEnd(profileSyncConfig, 'registrationCallsign')"
            />
          </label>
          <label class="field">
            <span>{{ t('cracCertificate') }}</span>
            <input
              v-model="profileSyncConfig.cracCertificate"
              autocomplete="off"
              :placeholder="i18nText('操作证书号', 'Certificate number')"
            />
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span>{{ t('registrationQth') }}</span>
            <input
              v-model="profileSyncConfig.registrationQth"
              autocomplete="off"
              :placeholder="i18nText('北京 昌平', 'Beijing Changping')"
            />
          </label>
          <label class="field">
            <span>{{ t('registrationRepeater') }}</span>
            <input
              v-model="profileSyncConfig.registrationRepeater"
              autocomplete="off"
              :placeholder="t('repeaterPlaceholder')"
            />
          </label>
        </div>
        <div class="profile-registration-actions">
          <button type="button" class="tool-button" :disabled="profileSyncBusy" @click="requestProfileRegistration">
            {{ t('submitReview') }}
          </button>
          <button type="button" class="tool-button" @click="authorQrOpen = true">
            {{ t('wechatContact') }}
          </button>
          <button type="button" class="tool-button" @click="profileKeyFileInput?.click()">
            {{ t('importProfileKey') }}
          </button>
          <button type="button" class="tool-button" :disabled="!profileSyncConfig.profileKey" @click="exportProfileKey">
            {{ t('exportProfileKey') }}
          </button>
          <button type="button" class="primary-action" :disabled="!hasProfileSyncRegistration" @click="profileSyncConfig.enabled = true; profileRegistrationOpen = false; syncSharedProfiles({ silent: false })">
            {{ t('enableSync') }}
          </button>
        </div>
        <p class="modal-hint">{{ t('registerHint') }}</p>
      </div>
    </div>

    <div v-if="aboutOpen" class="modal-backdrop" @click.self="aboutOpen = false">
      <div class="about-modal">
        <div class="modal-head">
          <h2>{{ t('aboutTitle') }} <span class="version-badge">{{ appVersion }}</span></h2>
          <p><button @click="checkAppUpdate(true)">检查更新</button> {{ updateStatus }}</p>
          <button type="button" class="icon-button" :title="t('close')" @click="aboutOpen = false">X</button>
        </div>
        <p>
          {{ t('aboutText1') }}
        </p>
        <p>
          {{ t('aboutText2') }}
        </p>
        <p v-if="isBootingLocalWebViewShell() || isPublicWebVersion">RadioID · DMR ID · {{ dmrDirectory.count.toLocaleString() }} · {{ dmrStatus }}</p>
        <label class="telemetry-toggle">
          <input v-model="clientTelemetryEnabled" type="checkbox" @change="toggleClientTelemetry" />
          <span>{{ t('anonymousTelemetry') }}</span>
        </label>
        <div class="about-actions">
          <a class="footer-link" href="https://github.com/54dashayu/ham-net-checkin" target="_blank" rel="noreferrer">
            <svg aria-hidden="true" viewBox="0 0 19 19">
              <use :href="`${serverBasePath}/icons.svg#github-icon`"></use>
            </svg>
            {{ t('githubProject') }}
          </a>
          <button type="button" class="tool-button" @click="authorQrOpen = true">
            {{ t('contactAuthor') }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="recordEditorOpen" class="modal-backdrop" @click.self="closeRecordEditor">
      <form class="record-modal" @submit.prevent="saveRecordEditor">
        <div class="panel-heading">
          <h2>{{ t('editRecord') }}</h2>
          <button type="button" class="icon-button" :title="t('close')" @click="closeRecordEditor">
            <RotateCcw :size="18" />
          </button>
        </div>

        <div class="callsign-row">
          <label class="field prefix-field">
            <span>{{ t('prefix') }}</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.prefix"
                autocomplete="off"
                :placeholder="t('number')"
                inputmode="numeric"
                @input="handleCallsignInput($event, editDraft, 'prefix')"
                @compositionend="handleCallsignCompositionEnd(editDraft, 'prefix')"
                @blur="editDraft.prefix = normalizePrefix(editDraft.prefix)"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.prefix"
                :title="t('clearPrefix')"
                @click="clearField(editDraft, 'prefix')"
              >
                X
              </button>
            </div>
          </label>
          <label class="field call-field">
            <span>{{ t('callsignRequired') }}</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.callsign"
                autocomplete="off"
                autocapitalize="characters"
                spellcheck="false"
                @input="handleCallsignInput($event, editDraft, 'callsign')"
                @compositionend="handleCallsignCompositionEnd(editDraft, 'callsign')"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.callsign"
                :title="t('clearCallsign')"
                @click="clearCallsignField(editDraft)"
              >
                X
              </button>
            </div>
          </label>
        </div>

        <div class="field-row">
          <label class="field">
            <span>QTH</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.qth"
                autocomplete="off"
                :aria-controls="autocompleteLabelId('edit', 'qth')"
                @focus="openAutocomplete('edit', 'qth')"
                @input="openAutocomplete('edit', 'qth')"
                @keydown="handleAutocompleteKeydown($event, 'edit', 'qth')"
                @blur="closeAutocompleteSoon"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.qth"
                :title="`${t('clearField')} QTH`"
                @click="clearField(editDraft, 'qth')"
              >
                X
              </button>
              <ul
                v-if="autocompleteOptions('edit', 'qth').length"
                :id="autocompleteLabelId('edit', 'qth')"
                class="autocomplete-menu"
              >
                <li
                  v-for="(value, index) in autocompleteOptions('edit', 'qth')"
                  :key="value"
                  :class="{ active: autocompleteState.activeIndex === index }"
                  @mousedown.prevent="chooseAutocompleteValue('edit', 'qth', value)"
                >
                  {{ value }}
                </li>
              </ul>
            </div>
          </label>
          <label class="field">
            <span>{{ t('deviceName') }}</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.device"
                autocomplete="off"
                :aria-controls="autocompleteLabelId('edit', 'device')"
                @focus="openAutocomplete('edit', 'device')"
                @input="openAutocomplete('edit', 'device')"
                @keydown="handleAutocompleteKeydown($event, 'edit', 'device')"
                @blur="closeAutocompleteSoon"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.device"
                :title="`${t('clearField')} ${t('device')}`"
                @click="clearField(editDraft, 'device')"
              >
                X
              </button>
              <ul
                v-if="autocompleteOptions('edit', 'device').length"
                :id="autocompleteLabelId('edit', 'device')"
                class="autocomplete-menu"
              >
                <li
                  v-for="(value, index) in autocompleteOptions('edit', 'device')"
                  :key="value"
                  :class="{ active: autocompleteState.activeIndex === index }"
                  @mousedown.prevent="chooseAutocompleteValue('edit', 'device', value)"
                >
                  {{ value }}
                </li>
              </ul>
            </div>
          </label>
          <label class="field">
            <span>{{ t('antenna') }}</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.antenna"
                autocomplete="off"
                :aria-controls="autocompleteLabelId('edit', 'antenna')"
                @focus="openAutocomplete('edit', 'antenna')"
                @input="openAutocomplete('edit', 'antenna')"
                @keydown="handleAutocompleteKeydown($event, 'edit', 'antenna')"
                @blur="closeAutocompleteSoon"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.antenna"
                :title="`${t('clearField')} ${t('antenna')}`"
                @click="clearField(editDraft, 'antenna')"
              >
                X
              </button>
              <ul
                v-if="autocompleteOptions('edit', 'antenna').length"
                :id="autocompleteLabelId('edit', 'antenna')"
                class="autocomplete-menu"
              >
                <li
                  v-for="(value, index) in autocompleteOptions('edit', 'antenna')"
                  :key="value"
                  :class="{ active: autocompleteState.activeIndex === index }"
                  @mousedown.prevent="chooseAutocompleteValue('edit', 'antenna', value)"
                >
                  {{ value }}
                </li>
              </ul>
            </div>
          </label>
        </div>

        <div class="field-row compact">
          <label class="field">
            <span>{{ t('mode') }}</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.mode"
                autocomplete="off"
                :aria-controls="autocompleteLabelId('edit', 'mode')"
                @focus="openAutocomplete('edit', 'mode')"
                @input="openAutocomplete('edit', 'mode')"
                @keydown="handleAutocompleteKeydown($event, 'edit', 'mode')"
                @blur="closeAutocompleteSoon"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.mode"
                :title="`${t('clearField')} ${t('mode')}`"
                @click="clearField(editDraft, 'mode')"
              >
                X
              </button>
              <ul
                v-if="autocompleteOptions('edit', 'mode').length"
                :id="autocompleteLabelId('edit', 'mode')"
                class="autocomplete-menu"
              >
                <li
                  v-for="(value, index) in autocompleteOptions('edit', 'mode')"
                  :key="value"
                  :class="{ active: autocompleteState.activeIndex === index }"
                  @mousedown.prevent="chooseAutocompleteValue('edit', 'mode', value)"
                >
                  {{ value }}
                </li>
              </ul>
            </div>
          </label>
          <label class="field">
            <span>{{ t('power') }}</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.power"
                autocomplete="off"
                :aria-controls="autocompleteLabelId('edit', 'power')"
                @focus="openAutocomplete('edit', 'power')"
                @input="openAutocomplete('edit', 'power')"
                @keydown="handleAutocompleteKeydown($event, 'edit', 'power')"
                @blur="closeAutocompleteSoon"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.power"
                :title="`${t('clearField')} ${t('power')}`"
                @click="clearField(editDraft, 'power')"
              >
                X
              </button>
              <ul
                v-if="autocompleteOptions('edit', 'power').length"
                :id="autocompleteLabelId('edit', 'power')"
                class="autocomplete-menu"
              >
                <li
                  v-for="(value, index) in autocompleteOptions('edit', 'power')"
                  :key="value"
                  :class="{ active: autocompleteState.activeIndex === index }"
                  @mousedown.prevent="chooseAutocompleteValue('edit', 'power', value)"
                >
                  {{ value }}
                </li>
              </ul>
            </div>
          </label>
          <label class="field">
            <span>{{ t('signal') }}</span>
            <div class="clearable-input">
              <input
                v-model="editDraft.signal"
                autocomplete="off"
                :aria-controls="autocompleteLabelId('edit', 'signal')"
                @focus="openAutocomplete('edit', 'signal')"
                @input="openAutocomplete('edit', 'signal')"
                @keydown="handleAutocompleteKeydown($event, 'edit', 'signal')"
                @blur="closeAutocompleteSoon"
              />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.signal"
                :title="`${t('clearField')} ${t('signal')}`"
                @click="clearField(editDraft, 'signal')"
              >
                X
              </button>
              <ul
                v-if="autocompleteOptions('edit', 'signal').length"
                :id="autocompleteLabelId('edit', 'signal')"
                class="autocomplete-menu"
              >
                <li
                  v-for="(value, index) in autocompleteOptions('edit', 'signal')"
                  :key="value"
                  :class="{ active: autocompleteState.activeIndex === index }"
                  @mousedown.prevent="chooseAutocompleteValue('edit', 'signal', value)"
                >
                  {{ value }}
                </li>
              </ul>
            </div>
          </label>
        </div>

        <div class="field-row">
          <label class="field">
            <span>{{ t('time') }}</span>
            <div class="clearable-input">
              <input v-model="editDraft.time" type="datetime-local" />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.time"
                :title="`${t('clearField')} ${t('time')}`"
                @click="clearField(editDraft, 'time')"
              >
                X
              </button>
            </div>
          </label>
          <label class="field">
            <span>{{ t('remarks') }}</span>
            <div class="clearable-input">
              <input v-model="editDraft.remarks" />
              <button
                type="button"
                class="input-clear-button"
                :disabled="!editDraft.remarks"
                :title="`${t('clearField')} ${t('remarks')}`"
                @click="clearField(editDraft, 'remarks')"
              >
                X
              </button>
            </div>
          </label>
        </div>

        <div class="modal-actions">
          <button type="button" class="tool-button" @click="closeRecordEditor">{{ t('cancel') }}</button>
          <button type="submit" class="primary-action">
            <Save :size="18" />
            {{ t('saveChanges') }}
          </button>
        </div>
      </form>
    </div>

    <footer class="app-footer">
      <span>{{ t('footerCredit') }}</span>
      <button
        type="button"
        class="footer-link footer-button"
        :title="t('aboutTitle')"
        @click="aboutOpen = true"
      >
        <Info :size="18" />
        {{ t('footerAbout') }}
      </button>
      <a class="footer-link" href="https://github.com/54dashayu/ham-net-checkin" target="_blank" rel="noreferrer">
        <svg aria-hidden="true" viewBox="0 0 19 19">
          <use :href="`${serverBasePath}/icons.svg#github-icon`"></use>
        </svg>
        {{ t('githubProject') }}
      </a>
    </footer>

    <p v-if="notice" class="toast" :class="{ top: noticePosition === 'top' }" role="status">
      {{ notice }}
    </p>
  </main>
</template>
