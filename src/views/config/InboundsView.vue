<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { CLIENTS, isSingboxClient } from "@/shared/model.js";
import { getConfigSubViewComponent } from "@/utils/preload.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import UiPanel from "@/components/ui/UiPanel.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";

const store = useSubGraft();
const { t } = useI18n();
const client = computed(() => store.state.project.client);
const activeInbounds = computed(() =>
  getConfigSubViewComponent("inbounds", client.value),
);
</script>

<template>
  <div class="space-y-4">
    <SectionHeader :title="t('入站', 'Inbounds')" />

    <component :is="activeInbounds" v-if="activeInbounds" />
    <UiPanel
      v-else
      :title="t(`${CLIENTS[client].name} 网络接管`, `${CLIENTS[client].name} Traffic Capture`)"
      raw-title
    >
      <p class="text-sm text-muted">
        {{
          t(
            '此客户端由应用管理系统 VPN 与本地代理监听。本编辑器不会向它写入 tun 或 mixed-in 对象。',
            'This client manages the system VPN and local proxy listener automatically. SubGraft does not write TUN or mixed inbound blocks for it.',
          )
        }}
      </p>
    </UiPanel>

    <NativeExtensionsPanel
      v-if="client === 'clash' || client === 'xray' || isSingboxClient(client)"
      section-key="inbounds"
      :title="t('入站', 'Inbounds')"
    />
  </div>
</template>
