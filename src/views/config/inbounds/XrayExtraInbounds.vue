<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { isEntryEnabled, XRAY_SERVER_INBOUND_PROTOCOLS } from "@/shared/model.js";
import { fragmentDisplayName, withAddRow } from "@/utils/format-label.js";
import { readUpload } from "@/utils/backup.js";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import CustomFragmentCard from "@/components/subgraft/CustomFragmentCard.vue";
import XrayServerInboundFields from "./XrayServerInboundFields.vue";

const SERVER_TYPE_LABELS = {
  vless: "VLESS",
  vmess: "VMess",
  trojan: "Trojan",
  shadowsocks: "Shadowsocks",
  hysteria: "Hysteria2",
  wireguard: "WireGuard",
};

const store = useSubGraft();
const { t, locale } = useI18n();
const c = computed(() => store.cfg.value);

const extraAddPos = computed(() => {
  const len = (c.value.extraInbounds || []).length;
  return store.addPosition("extraInbounds", len, len);
});

function isServerInbound(item) {
  return XRAY_SERVER_INBOUND_PROTOCOLS.has(item?.type);
}

function entryTypeBadge(item) {
  return SERVER_TYPE_LABELS[item?.type] || item?.type || "";
}

function entryPreview(item) {
  const server = isServerInbound(item);
  const addr = `${item.listen || (server ? "0.0.0.0" : "127.0.0.1")}:${item.port ?? ""}`;
  if (!server) return addr;
  if (item.type === "wireguard") return addr;
  if (item.type === "hysteria") {
    const sec = item.security || "tls";
    return sec && sec !== "none" ? `${addr} · ${sec}` : addr;
  }
  const transport = item.transport || "raw";
  const sec = item.security || "none";
  const stream = sec && sec !== "none" ? `${transport} + ${sec}` : transport;
  return `${addr} · ${stream}`;
}

const extraEntries = computed(() =>
  withAddRow(c.value.extraInbounds || [], extraAddPos.value, (item, idx) =>
    item.type === "custom" ? `custom:${item.id ?? idx}` : item.id ?? idx,
  ).map((entry) => {
    if (entry.isAdd) return entry;
    const item = entry.item;
    const enabled = isEntryEnabled(c.value, "extraInbounds", item, entry.idx);
    if (item.type === "custom") {
      return {
        ...entry,
        enabled,
        displayName: fragmentDisplayName(item, locale.value),
      };
    }
    return {
      ...entry,
      enabled,
      isServer: isServerInbound(item),
      displayName: String(item.tag || "").trim() || `${item.type}-in`,
      typeBadge: entryTypeBadge(item),
      preview: entryPreview(item),
    };
  }),
);

async function importCustomXrayInbound() {
  const text = await readUpload(".json,.txt");
  if (text !== null) {
    store.addInboundItem("extraInbounds", "custom", extraAddPos.value, text);
  }
}
</script>

<template>
  <UiPanel
    :title="t('服务端与扩展入站 · inbounds', 'Server & Extra Inbounds')"
    :note="t('可添加 VLESS、Trojan、Shadowsocks、Hysteria2、VMess、WireGuard 服务端入站，以及 SOCKS5、HTTP、Tunnel 或自定义 JSON 入站。', 'Add VLESS, Trojan, Shadowsocks, Hysteria2, VMess, WireGuard server inbounds, as well as SOCKS5, HTTP, Tunnel, or custom JSON inbounds.')"
    list
  >
    <div class="flex flex-col gap-2">
      <UiEntryList class="flex flex-col gap-2">
        <template v-for="entry in extraEntries" :key="entry.key">
          <UiAddRow
            v-if="entry.isAdd"
            sort-zone="extraInbounds"
            :add-index="extraAddPos"
            :aria-label="t('在此添加入站', 'Add inbound here')"
            show-fragment-menu
            @add="
              store.openModal('add-item', t('添加 Xray 入站', 'Add Xray Inbound'), {
                target: 'xray-inbound',
                index: extraAddPos,
              })
            "
            @add-custom="store.addInboundItem('extraInbounds', 'custom', extraAddPos, '')"
            @import-fragment="importCustomXrayInbound"
          />

          <CustomFragmentCard
            v-else-if="entry.item.type === 'custom'"
            kind="extraInbounds"
            :item="entry.item"
            :index="entry.idx"
            :name="entry.displayName"
            type-badge="JSON"
            :enabled="entry.enabled"
            sort-zone="extraInbounds"
            format="json"
            scope="inbound"
            section="inbounds"
            typing-prefix="xei"
            :switch-label="t('启用入站', 'Enable inbound')"
            :delete-label="t('删除入站', 'Delete inbound')"
            :show-code-label="false"
            @toggle="store.toggleItemEnabled('extraInbounds', entry.item, entry.idx, $event)"
            @delete="store.deleteInboundItem('extraInbounds', entry.idx)"
          />

          <UiEntryCard
            v-else
            kind="extraInbounds"
            :item-id="entry.item.id ?? entry.idx"
            :name="entry.displayName"
            :type-badge="entry.typeBadge"
            :preview="entry.preview"
            :disabled="!entry.enabled"
            sort-zone="extraInbounds"
            :sort-index="entry.idx"
          >
            <template #controls>
              <UiSwitch
                :model-value="entry.enabled"
                :label="t('启用入站', 'Enable inbound')"
                @update:model-value="store.toggleItemEnabled('extraInbounds', entry.item, entry.idx, $event)"
              />
              <UiButton variant="danger" size="xs" icon-only :title="t('删除', 'Delete')" :aria-label="t('删除入站', 'Delete inbound')" @click="store.deleteInboundItem('extraInbounds', entry.idx)">
                <UiIcon name="trash" :size="14" />
              </UiButton>
            </template>

            <XrayServerInboundFields
              v-if="entry.isServer"
              :item="entry.item"
            />

            <template v-else>
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <UiField :label="t('标签 · tag', 'Tag')" :model-value="entry.item.tag" placeholder="extra-in" @update:model-value="entry.item.tag = $event" @typing="store.saveTyping(`xei-t:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                <UiField :label="t('监听地址 · listen', 'Listen Address')" :model-value="entry.item.listen" placeholder="127.0.0.1" @update:model-value="entry.item.listen = $event" @typing="store.saveTyping(`xei-l:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                <UiField :label="t('端口 · port', 'Port')" :model-value="entry.item.port" type="number" @update:model-value="entry.item.port = $event" @typing="store.saveTyping(`xei-p:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />

                <UiField v-if="entry.item.type === 'socks'" :label="t('认证方式 · auth', 'Authentication')" :model-value="entry.item.auth || 'noauth'" :options="['noauth', 'password']" inline compact @update:model-value="entry.item.auth = $event" @commit="store.save({ markCustom: true })" />
                <template v-else-if="entry.item.type === 'http'">
                  <UiField :label="t('认证用户名（可选）', 'Username (Optional)')" :model-value="entry.item.username" sensitive @update:model-value="entry.item.username = $event" @typing="store.saveTyping(`xei-u:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('认证密码', 'Password')" :model-value="entry.item.password" type="password" sensitive @update:model-value="entry.item.password = $event" @typing="store.saveTyping(`xei-pw:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                </template>
                <template v-else>
                  <UiField :label="t('目标地址 · address', 'Target Address')" :model-value="entry.item.address" :placeholder="t('例如 1.1.1.1', 'e.g. 1.1.1.1')" @update:model-value="entry.item.address = $event" @typing="store.saveTyping(`xei-a:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('目标端口 · port', 'Target Port')" :model-value="entry.item.targetPort ?? 53" type="number" @update:model-value="entry.item.targetPort = $event" @typing="store.saveTyping(`xei-tp:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                  <UiField :label="t('传输协议 · network', 'Transport Protocol')" :model-value="entry.item.network || 'tcp,udp'" :options="['tcp,udp', 'udp', 'tcp']" inline compact @update:model-value="entry.item.network = $event" @commit="store.save({ markCustom: true })" />
                </template>
              </div>
              <div
                v-if="entry.item.type === 'socks'"
                class="subgraft-collapse"
                :data-open="entry.item.auth === 'password' ? 'true' : 'false'"
              >
                <div class="subgraft-collapse-inner" :inert="entry.item.auth !== 'password'">
                  <div class="grid grid-cols-1 gap-3 px-0.5 pb-1 sm:grid-cols-2">
                    <UiField :label="t('用户名', 'Username')" :model-value="entry.item.username" sensitive @update:model-value="entry.item.username = $event" @typing="store.saveTyping(`xei-u:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                    <UiField :label="t('密码', 'Password')" :model-value="entry.item.password" type="password" sensitive @update:model-value="entry.item.password = $event" @typing="store.saveTyping(`xei-pw:${entry.item.id}`, { markCustom: true })" @commit="store.endEditGroup()" />
                  </div>
                </div>
              </div>
              <UiToggleRow v-if="entry.item.type === 'socks'" :label="t('允许 UDP 转发 · udp', 'Allow UDP Relay')" :model-value="entry.item.udp !== false" @update:model-value="entry.item.udp = $event; store.save({ markCustom: true })" />
              <UiToggleRow v-else-if="entry.item.type === 'http'" :label="t('允许透明代理 · allowTransparent', 'Allow Transparent Proxy')" :model-value="Boolean(entry.item.allowTransparent)" @update:model-value="entry.item.allowTransparent = $event; store.save({ markCustom: true })" />
              <UiToggleRow v-else :label="t('透明重定向 · followRedirect', 'Follow Redirect')" :model-value="Boolean(entry.item.followRedirect)" @update:model-value="entry.item.followRedirect = $event; store.save({ markCustom: true })" />
            </template>
          </UiEntryCard>
        </template>
      </UiEntryList>
    </div>
  </UiPanel>
</template>
