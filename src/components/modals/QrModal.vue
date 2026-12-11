<script setup>
import { computed } from "vue";
import qrcode from "qrcode-generator";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import UiModal from "@/components/ui/UiModal.vue";
import UiButton from "@/components/ui/UiButton.vue";

const props = defineProps({
  url: { type: String, required: true },
});

const store = useSubGraft();
const { t } = useI18n();

const qrData = computed(() => {
  if (!props.url) return { count: 0, path: "", error: false };
  try {
    const qr = qrcode(0, "M");
    qr.addData(props.url);
    qr.make();
    const n = qr.getModuleCount();
    const parts = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) parts.push(`M${c} ${r}h1v1h-1z`);
      }
    }
    return { count: n, path: parts.join(""), error: false };
  } catch {
    return { count: 0, path: "", error: true };
  }
});

const count = computed(() => qrData.value.count);
const qrPath = computed(() => qrData.value.path);
const qrError = computed(() => qrData.value.error);

async function copy() {
  if (!props.url) return;
  try {
    await navigator.clipboard.writeText(props.url);
    store.toast(t("订阅链接已复制", "Subscription link copied"));
  } catch (err) {
    store.toast(err.message || t("复制失败", "Copy failed"));
  }
}
</script>

<template>
  <UiModal open :title="t('订阅二维码', 'Subscription QR Code')" @close="store.closeModal()">
    <div class="flex flex-col items-center gap-3 py-2 text-center">
      <div
        v-if="count"
        class="rounded-xl border border-line bg-white p-4 shadow-xs"
      >
        <svg
          :viewBox="`-2 -2 ${count + 4} ${count + 4}`"
          class="size-56"
          role="img"
          :aria-label="t('订阅二维码', 'Subscription QR Code')"
        >
          <rect
            :x="-2"
            :y="-2"
            :width="count + 4"
            :height="count + 4"
            fill="#ffffff"
          />
          <path :d="qrPath" fill="#111827" />
        </svg>
      </div>
      <p v-else-if="qrError" class="text-sm text-danger">{{ t("链接太长，无法生成二维码，请直接复制链接。", "The link is too long to render as a QR code. Please copy the link instead.") }}</p>
      <p v-else class="text-sm text-muted">{{ t("正在生成二维码…", "Generating QR code…") }}</p>
      <p class="text-xs text-muted">{{ t("使用客户端扫描，导入当前订阅。", "Scan with your proxy client to import this subscription.") }}</p>
    </div>

    <template #footer>
      <UiButton @click="store.closeModal()">{{ t("关闭", "Close") }}</UiButton>
      <UiButton variant="primary" @click="copy">{{ t("复制链接", "Copy Link") }}</UiButton>
    </template>
  </UiModal>
</template>
