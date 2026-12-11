import SourceModal from "./SourceModal.vue";
import BackendModal from "./BackendModal.vue";
import BackendWelcomeModal from "./BackendWelcomeModal.vue";
import ExportModal from "./ExportModal.vue";
import RulePickerModal from "./RulePickerModal.vue";
import BackupModal from "./BackupModal.vue";
import AddItemModal from "./AddItemModal.vue";
import ResetTemplateModal from "./ResetTemplateModal.vue";
import TemplatePickerModal from "./TemplatePickerModal.vue";
import SaveTemplateModal from "./SaveTemplateModal.vue";

export default {
  source: SourceModal,
  backend: BackendModal,
  "backend-welcome": BackendWelcomeModal,
  export: ExportModal,
  "rule-picker": RulePickerModal,
  backup: BackupModal,
  "add-item": AddItemModal,
  "reset-template": ResetTemplateModal,
  "template-picker": TemplatePickerModal,
  "save-template": SaveTemplateModal,
};
