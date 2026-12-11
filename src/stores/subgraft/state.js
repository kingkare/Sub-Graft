import { computed, markRaw, reactive } from "vue";
import { CLIENTS, hasBuiltinBackendDefault, isSingboxClient, newBuiltinBackend, newProject, validateProject } from "../../shared/model.js";
import { parseBackendQueryParam } from "../../utils/api.js";
import { resolveLocale } from "../../shared/i18n.js";
import { availableNavItems } from "../../utils/nav.js";

export const STORAGE_KEY = "subgraft-v1";
export const UNHYDRATED_STORAGE_KEY = "subgraft-unhydrated-v1";
const NAV_STORAGE_KEY = "subgraft-nav-v1";
const BACKEND_PROMPT_KEY = "subgraft-backend-prompt-v1";

function hasConfiguredBackend(project) {
  if (project?.preferences?.backends?.some((b) => Boolean(b?.url))) return true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Boolean(parsed?.preferences?.backends?.some((b) => Boolean(b?.url)));
  } catch {
    return false;
  }
}

export function shouldShowBackendPrompt(project) {
  if (!hasBuiltinBackendDefault()) {
    if (parseBackendQueryParam()) return true;
    return !hasConfiguredBackend(project);
  }
  try {
    const status = localStorage.getItem(BACKEND_PROMPT_KEY);
    if (status) return status === "pending";
    if (localStorage.getItem(STORAGE_KEY)) return false;
    localStorage.setItem(BACKEND_PROMPT_KEY, "pending");
  } catch {}
  return true;
}

export function dismissBackendPrompt() {
  try {
    localStorage.setItem(BACKEND_PROMPT_KEY, "dismissed");
  } catch {}
}

const VALID_VIEWS = new Set(["convert", "config", "settings"]);

function loadNavState() {
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(NAV_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function saveNavState(state) {
  try {
    if (typeof sessionStorage === "undefined") return;
    const tabs = {};
    if (state.workspaceTabs instanceof Map) {
      for (const [k, v] of state.workspaceTabs.entries()) {
        if (typeof k === "string" && typeof v === "string") tabs[k] = v;
      }
    }
    sessionStorage.setItem(
      NAV_STORAGE_KEY,
      JSON.stringify({
        appView: state.appView,
        page: state.page,
        client: state.project?.client,
        lastSingboxVariant: state.lastSingboxVariant,
        tabs,
      }),
    );
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function loadProjectState() {
  try {
    if (typeof localStorage === "undefined") {
      return { project: newProject(), unhydrated: new Set(Object.keys(CLIENTS)) };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { project: newProject(), unhydrated: new Set(Object.keys(CLIENTS)) };
    }
    const rawParsed = JSON.parse(raw);
    const project = validateProject(rawParsed);
    const savedUnhydrated = JSON.parse(localStorage.getItem(UNHYDRATED_STORAGE_KEY) || "[]");
    const unhydrated = new Set(
      Array.isArray(savedUnhydrated)
        ? savedUnhydrated.filter((id) => Object.hasOwn(CLIENTS, id))
        : [],
    );
    if (!rawParsed?.clients?.["singbox-lx"]) unhydrated.add("singbox-lx");
    return { project, unhydrated };
  } catch {
    return { project: newProject(), unhydrated: new Set(Object.keys(CLIENTS)) };
  }
}

export function saveUnhydratedClients(clients) {
  try {
    if (typeof localStorage === "undefined") return;
    if (!localStorage.getItem(STORAGE_KEY)) return;
    const list = [...clients].filter((id) => Object.hasOwn(CLIENTS, id));
    if (list.length) localStorage.setItem(UNHYDRATED_STORAGE_KEY, JSON.stringify(list));
    else localStorage.removeItem(UNHYDRATED_STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export function loadProject() {
  return loadProjectState().project;
}

export const defaultPreferences = () => ({
  defaultClient: "clash",
  defaultBackend: "",
  theme: "system",
  backends: hasBuiltinBackendDefault() ? [newBuiltinBackend()] : [],
});

export function createSubGraftState() {
  const { project: initialProject, unhydrated: unhydratedClients } = loadProjectState();
  initialProject.preferences ??= defaultPreferences();
  const savedNav = loadNavState();
  initialProject.client =
    savedNav?.client && Object.hasOwn(CLIENTS, savedNav.client)
      ? savedNav.client
      : initialProject.client;

  const initialAppView = VALID_VIEWS.has(savedNav?.appView)
    ? savedNav.appView
    : "convert";
  const allowedPages = availableNavItems(initialProject).map(([id]) => id);
  const initialPage =
    typeof savedNav?.page === "string" && allowedPages.includes(savedNav.page)
      ? savedNav.page
      : "general";
  const initialTabs = new Map();
  if (savedNav?.tabs && typeof savedNav.tabs === "object") {
    for (const [k, v] of Object.entries(savedNav.tabs)) {
      if (typeof v === "string") initialTabs.set(k, v);
    }
  }

  const state = reactive({
    project: initialProject,
    appView: initialAppView,
    page: initialPage,
    lastSingboxVariant: isSingboxClient(initialProject.client)
      ? initialProject.client
      : isSingboxClient(savedNav?.lastSingboxVariant)
        ? savedNav.lastSingboxVariant
        : "singbox",
    expandedEntries: new Set(),
    workspaceTabs: initialTabs,
    tabVersion: 0,
    addRowPositions: new Map(),
    pendingDnsServer: null,
    pendingMitmHost: false,
    pendingMitmHostIndex: null,

    // Repository / rule picker state
    repoId: isSingboxClient(initialProject.client) ? "sing" : "meta",
    repoFiles: markRaw([]),
    repoFolders: markRaw([]),
    repoFolder: "",
    repoLoaded: "",
    repoSearch: "",
    repoExt: "compatible",
    repoBusy: false,
    repoError: "",
    selectedFiles: new Set(),
    selectionFiles: new Map(),
    activeRuleId: null,

    // Preview & compilation state
    compileResult: null,
    compileBusy: false,
    previewDraft: "",
    previewVerified: "",
    previewEdited: false,
    previewSection: "",
    sectionPreviewResult: null,
    sectionDraft: "",
    sectionBaseline: "",
    sectionEditMode: false,

    editorDirty: false,
    editedSources: new Set(),
    manualNodesText: "",
    manualNodesInputFormat: "uri",
    manualNodesTextByClient: {},
    manualNodesErrorsByClient: {},
    manualNodesWarningsByClient: {},
    refreshingSourceIds: new Set(),
    refreshingAll: false,

    // Monotonic revision bumped on committed config/source/template mutations
    configRevision: 0,

    // Undo / Redo reactive indicators
    canUndo: false,
    canRedo: false,

    // Modal & Toast
    modal: {
      open: false,
      kind: "",
      title: "",
      props: {},
    },
    toast: {
      visible: false,
      message: "",
      actions: [],
    },
  });

  const cfg = computed(() => state.project.clients[state.project.client]);
  const fallbackPrefs = defaultPreferences();
  const prefs = computed(() => state.project.preferences || fallbackPrefs);

  const locale = computed(() => resolveLocale(prefs.value.locale));
  const isEn = computed(() => locale.value === "en");
  const t = (zh, en) => (locale.value === "en" ? en : zh);

  const navList = computed(() => availableNavItems(state.project, locale.value));

  const validationIssues = computed(() => {
    const res = state.compileResult;
    if (!res || res.client !== state.project.client || !res.errors?.length)
      return [];
    if (Array.isArray(res.errorDetails) && res.errorDetails.length) {
      return res.errorDetails;
    }
    return res.errors.map((message) => ({ message, section: "" }));
  });

  return {
    state,
    cfg,
    prefs,
    locale,
    isEn,
    t,
    navList,
    validationIssues,
    unhydratedClients,
  };
}
