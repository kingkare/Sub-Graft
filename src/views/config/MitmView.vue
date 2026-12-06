<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { useTextEntryList } from "@/composables/use-text-entry-list.js";
import { CLIENTS, isEntryEnabled } from "@/shared/model.js";
import { isRemoteFragment } from "@/utils/remote.js";
import SectionHeader from "@/components/subgraft/SectionHeader.vue";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiTabs from "@/components/ui/UiTabs.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";
import UiEntryCard from "@/components/ui/UiEntryCard.vue";
import UiEntryList from "@/components/ui/UiEntryList.vue";
import UiAddRow from "@/components/ui/UiAddRow.vue";
import NativeExtensionsPanel from "@/components/subgraft/NativeExtensionsPanel.vue";

const store = useSubGraft();
const { t } = useI18n();

const client = computed(() => store.state.project.client);
const hasMitm = computed(() => Boolean(CLIENTS[client.value]?.mitm));
const m = computed(() => store.cfg.value.mitm || {});

function setMitm(key, value) {
  (store.cfg.value.mitm ??= {})[key] = value;
}

const activeTab = computed({
  get: () => store.currentTab("mitm", "rewrite"),
  set: (v) => store.setTab("mitm", v),
});

const mitmTabs = computed(() => [
  ["rewrite", t("本地重写", "Local Rewrites")],
  ["remote", t("远程模块", "Remote Modules")],
  ["hostnames", t("主机名", "Hostnames")],
  ["certificate", t("CA 配置", "CA Certificate")],
]);

const isRemote = (item) => isRemoteFragment(item, "mitm");
const isLocal = (item) => !isRemote(item);

const hasLocalEntries = computed(() =>
  (store.cfg.value.nativeExtensionEntries?.mitm || []).some(isLocal),
);
const hasRemoteEntries = computed(() =>
  (store.cfg.value.nativeExtensionEntries?.mitm || []).some(isRemote),
);

const {
  draftValues: draftHosts,
  pendingIndex,
  addPos: hostAddPos,
  entries: hostEntries,
  addPending: addHost,
  commitRow: commitHost,
  deleteRow: deleteHost,
} = useTextEntryList({
  store,
  kind: "mitm.hostnames",
  idPrefix: "mitm-host",
  getValues: () => store.mitmHostValues(),
  setValues: (values) => setMitm("hostname", values.filter(Boolean).join("\n")),
  getPendingIndex: () =>
    store.state.pendingMitmHost
      ? (store.state.pendingMitmHostIndex ?? store.mitmHostValues().length)
      : null,
  setPending: (pos) => {
    store.state.pendingMitmHost = true;
    store.state.pendingMitmHostIndex = pos;
  },
  clearPending: () => {
    store.state.pendingMitmHost = false;
    store.state.pendingMitmHostIndex = null;
  },
  resetSource: () => store.state.project.client,
  onReset: (id, oldId) => {
    if (oldId && oldId !== id && store.state.pendingMitmHost) {
      store.state.pendingMitmHost = false;
      store.state.pendingMitmHostIndex = null;
    }
  },
  getInputId: (rowId) => `mitm-host-${rowId}`,
});

const hostDisplayEntries = computed(() =>
  hostEntries.value.map((entry) => {
    if (entry.isAdd) return entry;
    const item = entry.item;
    const enabled = item.value
      ? isEntryEnabled(store.cfg.value, "mitm.hostnames", item.value, item.rawIdx)
      : true;
    return {
      ...entry,
      enabled,
    };
  }),
);

let skipChangeEl = null;

function onHostInput(rowId, event) {
  if (skipChangeEl === event.target) {
    skipChangeEl = null;
  }
  draftHosts.value[rowId] = event.target.value;
}

function onHostChange(item, event) {
  if (skipChangeEl === event.target) {
    skipChangeEl = null;
    return;
  }
  commitHost(item, event.target.value);
}

function onHostEnter(item, event) {
  if (event.isComposing) return;
  event.preventDefault();
  const el = event.target;
  const value = el.value;
  const trimmed = String(value || "").trim();
  const unchanged =
    !item.isPending &&
    trimmed === item.value &&
    !Object.hasOwn(draftHosts.value, item.rowId);
  if (!unchanged) {
    commitHost(item, value);
  }
  skipChangeEl = el;
  el.blur();
  setTimeout(() => {
    if (skipChangeEl === el) skipChangeEl = null;
  }, 0);
}
</script>

<template>
  <div>
    <SectionHeader :title="t('MITM 与重写', 'MITM & Rewrite')" />

    <UiPanel v-if="!hasMitm" :title="t('当前客户端没有原生 MITM 模块', 'Native MITM Not Supported')">
      <p class="text-sm text-muted">
        {{ t('MITM 与 HTTPS 解密只会输出到支持该配置语法的客户端。', 'MITM and HTTPS decryption are only exported for clients that support this configuration syntax.') }}
      </p>
    </UiPanel>

    <template v-else>
      <UiTabs
        v-model="activeTab"
        :aria-label="t('MITM 与重写', 'MITM & Rewrite')"
        :tabs="mitmTabs"
      >
        <template v-if="['rewrite', 'remote'].includes(activeTab)" #actions>
          <UiButton
            variant="soft-primary"
            size="sm"
            @click="
              store.addNativeExtension(
                'mitm',
                '',
                '',
                undefined,
                activeTab === 'remote',
              )
            "
          >
            <UiIcon name="plus" :size="14" />
            <span>{{ t('添加', 'Add') }}</span>
          </UiButton>
        </template>
      </UiTabs>

      <Transition name="subgraft-tab" mode="out-in">
        <!-- Local rewrites -->
        <div v-if="activeTab === 'rewrite'" key="rewrite">
          <NativeExtensionsPanel
            section-key="mitm"
            :title="t('本地重写', 'Local Rewrites')"
            :filter-fn="isLocal"
          />
          <Transition name="subgraft-fade">
            <div
              v-if="!hasLocalEntries"
              class="subgraft-empty"
            >
              {{ t('没有本地重写配置。', 'No local rewrite rules yet.') }}
            </div>
          </Transition>
        </div>

        <!-- Remote modules -->
        <div v-else-if="activeTab === 'remote'" key="remote">
          <NativeExtensionsPanel
            section-key="mitm"
            :title="t('远程模块', 'Remote Modules')"
            :filter-fn="isRemote"
          />
          <Transition name="subgraft-fade">
            <div
              v-if="!hasRemoteEntries"
              class="subgraft-empty"
            >
              {{ t('没有远程模块。点击右上角的「添加」录入原生配置片段。', 'No remote modules yet. Click "Add" in the top-right corner to add a native config snippet.') }}
            </div>
          </Transition>
        </div>

        <!-- Hostnames -->
        <div v-else-if="activeTab === 'hostnames'" key="hostnames" class="flex flex-col gap-2">
          <UiEntryList class="flex flex-col gap-2">
            <template v-for="entry in hostDisplayEntries" :key="entry.key">
              <UiAddRow
                v-if="entry.isAdd"
                :sort-zone="pendingIndex !== null ? '' : 'mitm.hostnames'"
                :add-index="hostAddPos"
                :aria-label="t('添加主机名', 'Add hostname')"
                @add="addHost"
              />

              <UiEntryCard
                v-else
                kind="mitm.hostnames"
                :item-id="entry.item.rowId"
                :name="(draftHosts[entry.item.rowId] ?? entry.item.value) || t('新主机名', 'New Hostname')"
                :preview="entry.item.value ? t('MITM 主机名', 'MITM Hostname') : t('填写要匹配的域名', 'Enter domain to match')"
                :disabled="!entry.enabled"
                :sort-zone="entry.item.isPending ? '' : 'mitm.hostnames'"
                :sort-index="entry.item.isPending ? undefined : entry.item.rawIdx"
              >
                <template #controls>
                  <UiSwitch
                    v-if="entry.item.value"
                    :model-value="entry.enabled"
                    :label="t('启用条目', 'Enable entry')"
                    @update:model-value="
                      store.toggleEntryEnabled('mitm.hostnames', entry.item.value, entry.item.rawIdx, $event)
                    "
                  />
                  <UiButton
                    variant="danger"
                    size="xs"
                    icon-only
                    :title="t('删除', 'Delete')"
                    :aria-label="t('删除主机名', 'Delete hostname')"
                    @click="deleteHost(entry.item)"
                  >
                    <UiIcon name="trash" :size="14" />
                  </UiButton>
                </template>

                <label class="flex flex-col gap-1.5">
                  <span class="text-sm font-medium text-ink">{{ t('主机名', 'Hostname') }}</span>
                  <input
                    :id="`mitm-host-${entry.item.rowId}`"
                    :name="`mitm-host-${entry.item.rowId}`"
                    type="text"
                    :value="draftHosts[entry.item.rowId] ?? entry.item.value"
                    :placeholder="t('例如 *.example.com', 'e.g. *.example.com')"
                    class="subgraft-input"
                    @input="onHostInput(entry.item.rowId, $event)"
                    @change="onHostChange(entry.item, $event)"
                    @keydown.enter="onHostEnter(entry.item, $event)"
                  />
                </label>
              </UiEntryCard>
            </template>
          </UiEntryList>
        </div>

        <!-- CA Certificate -->
        <div v-else key="certificate">
          <UiPanel
            :title="t('HTTPS 解密', 'HTTPS Decryption')"
            collapsible
            :open="Boolean(m.enabled)"
            :closed-note="t('已关闭 MITM HTTPS 解密；开启后可配置证书与解密选项。', 'MITM HTTPS decryption is disabled. Enable it to configure certificate and decryption options.')"
          >
            <template #action>
              <UiSwitch
                :model-value="Boolean(m.enabled)"
                :label="t('启用 MITM', 'Enable MITM')"
                @update:model-value="
                  setMitm('enabled', $event);
                  store.save({ markCustom: true });
                "
              />
            </template>

            <UiToggleRow
              :label="client === 'quantumultx' ? t('跳过服务端证书校验 · skip_validating_cert', 'Skip Server Certificate Verification') : t('跳过服务端证书校验 · skip-server-cert-verify', 'Skip Server Certificate Verification')"
              :model-value="Boolean(m.skipCertVerify)"
              @update:model-value="
                setMitm('skipCertVerify', $event);
                store.save({ markCustom: true });
              "
            />
            <UiToggleRow
              v-if="['loon', 'shadowrocket'].includes(client)"
              :label="t('启用 HTTP/2 解密 · h2', 'Enable HTTP/2 Decryption')"
              :model-value="Boolean(m.h2)"
              @update:model-value="
                setMitm('h2', $event);
                store.save({ markCustom: true });
              "
            />

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <UiField
                :label="t('PKCS#12 / p12 · Base64（可选）', 'PKCS#12 Certificate (Base64, Optional)')"
                :model-value="m.p12"
                area
                wide
                sensitive
                :placeholder="t('仅当前会话保留，发布完整配置会包含；只解密「主机名」标签页中的域名', 'Kept for this session only and included when publishing full configs; only decrypts domains listed in the Hostnames tab')"
                @update:model-value="setMitm('p12', $event)"
                @typing="store.saveTyping('mitm.p12', { markCustom: true })"
                @commit="store.endEditGroup()"
              />
              <UiField
                :label="t('证书密码', 'Certificate Passphrase')"
                :model-value="m.passphrase"
                type="password"
                wide
                sensitive
                :placeholder="t('证书私钥密码（仅当前会话保留）', 'Private key passphrase (kept for this session only)')"
                @update:model-value="setMitm('passphrase', $event)"
                @typing="store.saveTyping('mitm.passphrase', { markCustom: true })"
                @commit="store.endEditGroup()"
              />
            </div>
          </UiPanel>
        </div>
      </Transition>
    </template>
  </div>
</template>
