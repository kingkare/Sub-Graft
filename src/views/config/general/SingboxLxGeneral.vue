<script setup>
import { computed } from "vue";
import { useSubGraft } from "@/stores";
import { useI18n } from "@/composables/use-i18n.js";
import { defaultSingboxLx, lines } from "@/shared/model.js";
import UiPanel from "@/components/ui/UiPanel.vue";
import UiButton from "@/components/ui/UiButton.vue";
import UiIcon from "@/components/ui/UiIcon.vue";
import UiSwitch from "@/components/ui/UiSwitch.vue";
import UiToggleRow from "@/components/ui/UiToggleRow.vue";
import UiField from "@/components/ui/UiField.vue";
import UiMultiSelect from "@/components/ui/UiMultiSelect.vue";
import UiDisclosure from "@/components/ui/UiDisclosure.vue";
import FormattedLabel from "@/components/ui/FormattedLabel.vue";

const store = useSubGraft();
const { t } = useI18n();
const c = computed(() => store.cfg.value);
const lx = computed(() => c.value.lx || defaultSingboxLx());

function setLx(key, value) {
  c.value.lx ??= defaultSingboxLx();
  c.value.lx[key] = value;
}

const outboundTagOptions = computed(() => {
  const seen = new Set();
  const out = [];
  for (const g of c.value.groups || []) {
    const tag = String(g?.name || "").trim();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  for (const n of c.value.nodes || []) {
    const tag = String(n?.tag || n?.name || "").trim();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
});

const detourModeOptions = computed(() => [
  ["default", t("默认开启 (true)", "Default (true)")],
  ["custom", t("自定义", "Custom")],
  ["disabled", t("禁用 (false)", "Disabled (false)")],
]);

const mtuAlignOptions = computed(() => [
  ["clamp", t("clamp（推荐）", "clamp (Default)")],
  ["fill", "fill"],
  ["off", t("off（关闭）", "off")],
]);

const stripModeOptions = computed(() => [
  ["default", t("默认全部过滤", "Default Catalog")],
  ["custom", t("自定义 TLS 过滤", "Custom TLS Filters")],
  ["disabled", t("禁用 (false)", "Disabled (false)")],
]);

const triBoolOptions = computed(() => [
  ["", t("未指定", "Unset")],
  ["true", "true"],
  ["false", "false"],
]);

const tlsMethodOptions = computed(() => [
  ["off", t("关闭 (off)", "Off")],
  ["record_fragment", "record_fragment"],
  ["fragment", "fragment"],
  ["delay", "delay"],
]);

const quicMethodOptions = computed(() => [
  ["off", t("关闭 (off)", "Off")],
  ["decoy_first_byte", "decoy_first_byte"],
  ["delay", "delay"],
]);

const overflowOptions = computed(() => [
  ["wait", "wait"],
  ["build", "build"],
]);

async function handleCopyFromSingbox() {
  try {
    await store.copyFromSingbox();
  } catch (err) {
    store.toast(err.message);
  }
}
</script>

<template>
  <div class="space-y-4">
    <!-- Quick copy from vanilla sing-box -->
    <UiPanel
      :title="t('sing-box-lx 专属配置 · lx', 'sing-box-lx Extensions')"
      :note="t('sing-box-lx 与原版 sing-box 的配置和订阅链接完全独立，可一键复制原版配置作为起点。', 'sing-box-lx maintains its own config and subscription link separately from vanilla sing-box.')"
      header-only
    >
      <template #action>
        <UiButton variant="soft-primary" size="sm" @click="handleCopyFromSingbox">
          <UiIcon name="copy" :size="14" />
          <span>{{ t("从原版 sing-box 复制", "Copy from Vanilla sing-box") }}</span>
        </UiButton>
      </template>
    </UiPanel>

    <!-- lx.detour -->
    <UiPanel
      :title="t('嵌套代理优化 · lx.detour', 'Detour Optimization')"
      :note="t('控制经由 detour 转发的嵌套隧道自动 MTU 对齐与抗 DPI 策略剥离；默认开启以对齐上游 MTU。', 'Controls automatic MTU alignment and anti-DPI filter stripping on detoured tunnels; enabled by default.')"
    >
      <UiField
        :label="t('模式 · detour', 'Mode')"
        :model-value="lx.detourMode || 'default'"
        :options="detourModeOptions"
        inline
        compact
        @update:model-value="setLx('detourMode', $event)"
        @commit="store.save({ markCustom: true })"
      />
      <template v-if="lx.detourMode === 'custom'">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('MTU 对齐 · mtu_align', 'MTU Alignment')"
            :model-value="lx.detourMtuAlign || ''"
            :options="mtuAlignOptions"
            omit-value="clamp"
            inline
            compact
            @update:model-value="setLx('detourMtuAlign', $event)"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('剥离抗 DPI 过滤 · strip', 'Strip Filters')"
            :model-value="lx.detourStripMode || 'default'"
            :options="stripModeOptions"
            inline
            compact
            @update:model-value="setLx('detourStripMode', $event)"
            @commit="store.save({ markCustom: true })"
          />
        </div>

        <div
          v-if="lx.detourStripMode === 'custom'"
          class="grid grid-cols-2 gap-3 rounded-md bg-canvas/70 p-3 sm:grid-cols-4"
        >
          <UiField
            :label="t('tls.fragment', 'tls.fragment')"
            :model-value="lx.detourStripTlsFragment || ''"
            :options="triBoolOptions"
            dropdown
            @update:model-value="setLx('detourStripTlsFragment', $event)"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('tls.spoof', 'tls.spoof')"
            :model-value="lx.detourStripTlsSpoof || ''"
            :options="triBoolOptions"
            dropdown
            @update:model-value="setLx('detourStripTlsSpoof', $event)"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('tls.kernel', 'tls.kernel')"
            :model-value="lx.detourStripTlsKernel || ''"
            :options="triBoolOptions"
            dropdown
            @update:model-value="setLx('detourStripTlsKernel', $event)"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('tls.engine', 'tls.engine')"
            :model-value="lx.detourStripTlsEngine || ''"
            :options="triBoolOptions"
            dropdown
            @update:model-value="setLx('detourStripTlsEngine', $event)"
            @commit="store.save({ markCustom: true })"
          />
        </div>

        <div class="flex min-w-0 flex-col gap-1.5">
          <div class="inline-flex flex-wrap items-baseline gap-x-1 text-sm leading-snug font-medium text-ink">
            <FormattedLabel :text="t('豁免出站 · except_outbounds', 'Excluded Outbounds')" />
          </div>
          <UiMultiSelect
            :model-value="lines(lx.detourExceptOutbounds)"
            :options="outboundTagOptions"
            :placeholder="t('选择不进行对齐与过滤的出站标签（可选）', 'Select outbounds exempt from alignment and stripping (optional)')"
            :aria-label="t('豁免出站', 'Excluded outbounds')"
            @update:model-value="setLx('detourExceptOutbounds', ($event || []).join('\n')); store.save({ markCustom: true })"
          />
        </div>
      </template>
    </UiPanel>

    <!-- lx.sniff_guard -->
    <UiPanel
      :title="t('防 SNI 嗅探劫持 · lx.sniff_guard', 'Sniff Guard')"
      collapsible
      :open="Boolean(lx.sniffGuardEnabled)"
      :note="t('保护经中转节点或路由器发出的 TLS / QUIC 握手不被沿途 SNI 嗅探重路由。', 'Protects TLS/QUIC handshakes from being rerouted by SNI sniffing on intermediate relays or routers.')"
    >
      <template #action>
        <UiSwitch
          :model-value="Boolean(lx.sniffGuardEnabled)"
          :label="t('启用防 SNI 嗅探劫持', 'Enable Sniff Guard')"
          @update:model-value="setLx('sniffGuardEnabled', $event); store.save({ markCustom: true })"
        />
      </template>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('TLS 保护方式 · tls.method', 'TLS Protection Method')"
          :model-value="lx.sniffGuardTlsMethod || ''"
          :options="tlsMethodOptions"
          omit-value="off"
          dropdown
          clearable
          :placeholder="t('默认关闭 (off)', 'Off by default')"
          @update:model-value="setLx('sniffGuardTlsMethod', $event)"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          v-if="lx.sniffGuardTlsMethod === 'delay'"
          :label="t('TLS 延迟 · tls.delay', 'TLS Delay')"
          :model-value="lx.sniffGuardTlsDelay"
          placeholder="300ms"
          @update:model-value="setLx('sniffGuardTlsDelay', $event)"
          @typing="store.saveTyping('lx.sgTlsDelay', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('QUIC 保护方式 · quic.method', 'QUIC Protection Method')"
          :model-value="lx.sniffGuardQuicMethod || ''"
          :options="quicMethodOptions"
          omit-value="off"
          dropdown
          clearable
          :placeholder="t('默认关闭 (off)', 'Off by default')"
          @update:model-value="setLx('sniffGuardQuicMethod', $event)"
          @commit="store.save({ markCustom: true })"
        />
        <UiField
          v-if="lx.sniffGuardQuicMethod === 'delay'"
          :label="t('QUIC 延迟 · quic.delay', 'QUIC Delay')"
          :model-value="lx.sniffGuardQuicDelay"
          placeholder="300ms"
          @update:model-value="setLx('sniffGuardQuicDelay', $event)"
          @typing="store.saveTyping('lx.sgQuicDelay', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>

      <UiToggleRow
        :label="t('持久化 TLS 检测结果 · tls.persist', 'Persist TLS Relay Labels')"
        :model-value="Boolean(lx.sniffGuardTlsPersist)"
        @update:model-value="setLx('sniffGuardTlsPersist', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('持久化 QUIC 检测结果 · quic.persist', 'Persist QUIC Relay Labels')"
        :model-value="Boolean(lx.sniffGuardQuicPersist)"
        @update:model-value="setLx('sniffGuardQuicPersist', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('覆盖节点自身分片配置 · override', 'Override Node Fragment Settings')"
        :model-value="Boolean(lx.sniffGuardOverride)"
        @update:model-value="setLx('sniffGuardOverride', $event); store.save({ markCustom: true })"
      />

      <UiDisclosure
        disclosure-key="singbox-lx-sg-more"
        :title="t('高级节点筛选与载体策略', 'Advanced Node Filter & Carrier Policy')"
      >
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <UiField
            :label="t('仅保护 SNI 不匹配节点 · nodes.sni_mismatch', 'Only Protect SNI-Mismatch Nodes')"
            :model-value="lx.sniffGuardSniMismatch || ''"
            :options="triBoolOptions"
            dropdown
            @update:model-value="setLx('sniffGuardSniMismatch', $event)"
            @commit="store.save({ markCustom: true })"
          />
          <UiField
            :label="t('适用出站类型 · nodes.outbound_type', 'Applicable Outbound Types')"
            :model-value="lx.sniffGuardOutboundTypes"
            :placeholder="t('例如 vless, masque（留空全部，填 false 关闭）', 'e.g. vless, masque (blank=all, false=disable)')"
            @update:model-value="setLx('sniffGuardOutboundTypes', $event)"
            @typing="store.saveTyping('lx.sgOutTypes', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
          <UiField
            :label="t('中转载体判定 · detour_type（每行一条）', 'Detour Carrier Policy (one per line)')"
            :model-value="lx.sniffGuardDetourType"
            area
            auto-grow
            :rows="3"
            wide
            mono
            placeholder="direct=clean&#10;ssh=clean&#10;*=suspect"
            @update:model-value="setLx('sniffGuardDetourType', $event)"
            @typing="store.saveTyping('lx.sgDetourType', { markCustom: true })"
            @commit="store.endEditGroup()"
          />
        </div>
      </UiDisclosure>
    </UiPanel>

    <!-- lx.masque, lx.trusttunnel, lx.wg -->
    <UiPanel :title="t('协议空闲超时与 WireGuard 调优 · lx.wg / masque / trusttunnel', 'Protocol Idle Timeouts & WireGuard Tuning')">
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <UiField
          :label="t('MASQUE 全局空闲超时 · lx.masque.idle_timeout', 'MASQUE Global Idle Timeout')"
          :model-value="lx.masqueIdleTimeout"
          :placeholder="t('例如 5m（留空关闭）', 'e.g. 5m (off if empty)')"
          @update:model-value="setLx('masqueIdleTimeout', $event)"
          @typing="store.saveTyping('lx.masqueIdle', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('TrustTunnel 全局空闲超时 · lx.trusttunnel.idle_timeout', 'TrustTunnel Global Idle Timeout')"
          :model-value="lx.trusttunnelIdleTimeout"
          placeholder="5m"
          @update:model-value="setLx('trusttunnelIdleTimeout', $event)"
          @typing="store.saveTyping('lx.ttIdle', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
        <UiField
          :label="t('WG 读缓冲包数 · lx.wg.buffers.read_datagram_count', 'WG Read Buffer Datagrams (1–128)')"
          :model-value="lx.wgReadDatagramCount"
          type="number"
          placeholder="128"
          @update:model-value="setLx('wgReadDatagramCount', $event)"
          @typing="store.saveTyping('lx.wgRdc', { markCustom: true })"
          @commit="store.endEditGroup()"
        />
      </div>

      <UiToggleRow
        :label="t('按 MTU 分配 WG 发送缓冲 · lx.wg.buffers.send_by_mtu', 'Allocate WG Send Buffer by MTU')"
        :model-value="lx.wgSendByMtu !== false"
        @update:model-value="setLx('wgSendByMtu', $event); store.save({ markCustom: true })"
      />
      <UiToggleRow
        :label="t('单 Peer 使用已连接套接字 · lx.wg.connected_socket', 'Use Connected Socket in Single-Peer Mode')"
        :model-value="Boolean(lx.wgConnectedSocket)"
        @update:model-value="setLx('wgConnectedSocket', $event); store.save({ markCustom: true })"
      />

      <UiDisclosure
        disclosure-key="singbox-lx-wg-idle"
        :title="t('移动端 WG 空闲休眠 · lx.wg.idle（仅移动端 AAR）', 'Mobile WG Idle Suspend (AAR Only)')"
      >
        <p class="rounded-md bg-canvas px-3 py-1.5 text-xs text-muted">
          {{
            t(
              "仅适用于包含 with_lx_idle_suspend 编译标签的移动端 AAR 构建；桌面端 sing-box-lx 二进制会在启动时拒绝 lx.wg.idle 字段。",
              "Only supported on mobile AAR builds compiled with with_lx_idle_suspend; desktop sing-box-lx binaries reject lx.wg.idle at startup.",
            )
          }}
        </p>
        <UiToggleRow
          :label="t('输出 lx.wg.idle 配置块', 'Emit lx.wg.idle Block')"
          :model-value="Boolean(lx.wgIdleEnabled)"
          @update:model-value="setLx('wgIdleEnabled', $event); store.save({ markCustom: true })"
        />
        <template v-if="lx.wgIdleEnabled">
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <UiField
              :label="t('闲置挂起时间 · suspend', 'Idle Suspend')"
              :model-value="lx.wgIdleSuspend"
              placeholder="30s"
              @update:model-value="setLx('wgIdleSuspend', $event)"
              @typing="store.saveTyping('lx.wgSusp', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('路由可达端点挂起 · suspend_reachable', 'Reachable Suspend')"
              :model-value="lx.wgIdleSuspendReachable"
              placeholder="5m"
              @update:model-value="setLx('wgIdleSuspendReachable', $event)"
              @typing="store.saveTyping('lx.wgSuspR', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('彻底销毁等待 · teardown', 'Full Teardown Delay')"
              :model-value="lx.wgIdleTeardown"
              placeholder="10m"
              @update:model-value="setLx('wgIdleTeardown', $event)"
              @typing="store.saveTyping('lx.wgTd', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('并发构建上限 · build_max', 'Max Concurrent Builds')"
              :model-value="lx.wgIdleBuildMax"
              type="number"
              placeholder="4"
              @update:model-value="setLx('wgIdleBuildMax', $event)"
              @typing="store.saveTyping('lx.wgBmax', { markCustom: true })"
              @commit="store.endEditGroup()"
            />
            <UiField
              :label="t('超出上限策略 · build_overflow', 'Build Overflow Strategy')"
              :model-value="lx.wgIdleBuildOverflow || ''"
              :options="overflowOptions"
              omit-value="wait"
              inline
              compact
              @update:model-value="setLx('wgIdleBuildOverflow', $event)"
              @commit="store.save({ markCustom: true })"
            />
          </div>
          <UiToggleRow
            :label="t('首次拨号时再创建设备 · lazy_build', 'Lazy Device Build on First Dial')"
            :model-value="Boolean(lx.wgIdleLazyBuild)"
            @update:model-value="setLx('wgIdleLazyBuild', $event); store.save({ markCustom: true })"
          />
        </template>
      </UiDisclosure>
    </UiPanel>
  </div>
</template>
