import type { ApogeeUiLocale } from '@apogee/kernel';

/**
 * Clean-room Swarm UI (`plugin://swarm--swarm_board-...`) & host fallback dictionaries.
 *
 * Only `zh-CN` and `zh-TW` plugin dictionaries are provided; any other language falls
 * back cleanly to English (`uiLocale === 'en'`, restoring original text).
 */

const SWARM_EXACT_ZH_CN = new Map<string, string>([
  ['Overview', '概览'],
  ['Board', '看板'],
  ['Members', '成员'],
  ['Graph', '图谱'],
  ['Raw', '原始'],
  ['Live', '实时'],
  ['Reconnecting', '正在重连'],
  ['Goal', '目标'],
  ['Threads', '线程'],
  ['Done', '已完成'],
  ['Other', '其他'],
  ['The team', '团队'],
  ['Coordinator', '协调者'],
  ['Active', '运行中'],
  ['Working', '工作中'],
  ['Waiting', '等待中'],
  ['Stopped', '已停止'],
  ['Killed', '已终止'],
  ['Status', '状态'],
  ['Timeline', '时间线'],
  ['Workers', '工作节点'],
  ['From anyone', '来自任何人'],
  ['To anyone', '发给任何人'],
  ['To no one', '未指定对象'],
  ['To @all', '发给 @all'],
  ['All channels', '全部频道'],
  ['All', '全部'],
  ['New', '新建'],
  ['Follow', '跟随'],
  ['Filters', '筛选'],
  ['Show more', '展开更多'],
  ['Show less', '收起'],
  ['Pause replay', '暂停回放'],
  ['Play replay', '播放回放'],
  ['Export GIF', '导出 GIF'],
  ['Copy', '复制'],
  ['Copied', '已复制'],
  ['Copy failed', '复制失败'],
  ['tasks done', '项任务已完成'],
  ['task done', '项任务已完成'],
  ['Open coordinator chat', '打开协调者对话'],
  ['Narrator’s page', '叙事者页面'],
  ["Narrator's page", '叙事者页面'],
  ['overview · from the narrator’s notes', '概览 · 来自叙事者笔记'],
  ["overview · from the narrator's notes", '概览 · 来自叙事者笔记'],
  [
    'No narrator in this swarm. Ask the coordinator to add one.',
    '当前 Swarm 尚无叙事者，可让协调者添加一个。',
  ],
  [
    'Want this view different? Tell the coordinator.',
    '想调整此视图？直接告诉协调者。',
  ],
  [
    "Looking for this conversation's swarm…",
    '正在查找当前对话的 Swarm…',
  ],
  [
    'Looking for this conversation’s swarm…',
    '正在查找当前对话的 Swarm…',
  ],
  ['Updates automatically', '自动更新'],
  ['Untitled swarm', '未命名 Swarm'],
  ['Click to hide from the board', '点击从看板隐藏'],
  ['Posts in every channel', '全部频道的消息'],
  ['Not on the roster', '不在成员列表中'],
  ['The narrator is updating the overview', '叙事者正在更新概览'],
  ['Could not load earlier posts', '无法加载更早的消息'],
]);

const SWARM_EXACT_ZH_TW = new Map<string, string>([
  ['Overview', '概覽'],
  ['Board', '看板'],
  ['Members', '成員'],
  ['Graph', '圖譜'],
  ['Raw', '原始'],
  ['Live', '即時'],
  ['Reconnecting', '正在重新連線'],
  ['Goal', '目標'],
  ['Threads', '執行緒'],
  ['Done', '已完成'],
  ['Other', '其他'],
  ['The team', '團隊'],
  ['Coordinator', '協調者'],
  ['Active', '執行中'],
  ['Working', '工作中'],
  ['Waiting', '等待中'],
  ['Stopped', '已停止'],
  ['Killed', '已終止'],
  ['Status', '狀態'],
  ['Timeline', '時間軸'],
  ['Workers', '工作節點'],
  ['From anyone', '來自任何人'],
  ['To anyone', '傳送給任何人'],
  ['To no one', '未指定對象'],
  ['To @all', '傳送給 @all'],
  ['All channels', '全部頻道'],
  ['All', '全部'],
  ['New', '新增'],
  ['Follow', '跟隨'],
  ['Filters', '篩選'],
  ['Show more', '顯示更多'],
  ['Show less', '收合'],
  ['Pause replay', '暫停重播'],
  ['Play replay', '播放重播'],
  ['Export GIF', '匯出 GIF'],
  ['Copy', '複製'],
  ['Copied', '已複製'],
  ['Copy failed', '複製失敗'],
  ['tasks done', '項任務已完成'],
  ['task done', '項任務已完成'],
  ['Open coordinator chat', '開啟協調者對話'],
  ['Narrator’s page', '敘事者頁面'],
  ["Narrator's page", '敘事者頁面'],
  ['overview · from the narrator’s notes', '概覽 · 來自敘事者筆記'],
  ["overview · from the narrator's notes", '概覽 · 來自敘事者筆記'],
  [
    'No narrator in this swarm. Ask the coordinator to add one.',
    '目前 Swarm 尚無敘事者，可請協調者新增一位。',
  ],
  [
    'Want this view different? Tell the coordinator.',
    '想調整此檢視？直接告訴協調者。',
  ],
  [
    "Looking for this conversation's swarm…",
    '正在尋找目前對話的 Swarm…',
  ],
  [
    'Looking for this conversation’s swarm…',
    '正在尋找目前對話的 Swarm…',
  ],
  ['Updates automatically', '自動更新'],
  ['Untitled swarm', '未命名 Swarm'],
  ['Click to hide from the board', '點擊從看板隱藏'],
  ['Posts in every channel', '全部頻道的訊息'],
  ['Not on the roster', '不在成員清單中'],
  ['The narrator is updating the overview', '敘事者正在更新概覽'],
  ['Could not load earlier posts', '無法載入較早的訊息'],
]);

const HOST_FALLBACK_ZH_CN = new Map<string, string>([
  ['New Conversation', '新对话'],
  ['Automations', '自动化'],
  ['Plugins', '插件'],
  ['Projects', '项目'],
  ['This computer', '此计算机'],
  ['Conversations', '对话'],
  ['Settings', '设置'],
  ['Appearance', '外观'],
  ['History', '历史记录'],
  ['Model', '模型'],
]);

const HOST_FALLBACK_ZH_TW = new Map<string, string>([
  ['New Conversation', '新對話'],
  ['Automations', '自動化'],
  ['Plugins', '外掛程式'],
  ['Projects', '專案'],
  ['This computer', '這部電腦'],
  ['Conversations', '對話'],
  ['Settings', '設定'],
  ['Appearance', '外觀'],
  ['History', '歷史記錄'],
  ['Model', '模型'],
]);

const FRACTION_OF_RE = /^(\d+)\s+of\s+(\d+)$/;
const FRACTION_TASKS_DONE_RE = /^(\d+)\s+of\s+(\d+)\s+tasks?\s+done$/;
const YOU_SUFFIX_RE = /^([^\s].{0,40}?)\s+\(you\)$/;

/**
 * Translates a trimmed short UI chrome string for Swarm sub-panels (and emergency
 * host DOM fallback when official React i18n discovery is unavailable).
 * Returns `null` when `uiLocale === 'en'` or no translation matches.
 */
export function translateSwarmOrFallbackText(
  trimmed: string,
  uiLocale: ApogeeUiLocale,
  includeHostFallback = false
): string | null {
  if (uiLocale === 'en' || !trimmed || trimmed.length > 140) return null;

  const swarmMap = uiLocale === 'zh-TW' ? SWARM_EXACT_ZH_TW : SWARM_EXACT_ZH_CN;
  const exact = swarmMap.get(trimmed);
  if (exact) return exact;

  if (includeHostFallback) {
    const hostMap = uiLocale === 'zh-TW' ? HOST_FALLBACK_ZH_TW : HOST_FALLBACK_ZH_CN;
    const hostHit = hostMap.get(trimmed);
    if (hostHit) return hostHit;
  }

  // Prefix-bucketed templates: O(1) prefix gate avoids regex work on unrelated labels.
  if (trimmed.startsWith('From ') && trimmed.length <= 48) {
    const target = trimmed.slice(5).trim();
    if (target) {
      return uiLocale === 'zh-TW' ? `來自 ${target}` : `来自 ${target}`;
    }
  }

  if (trimmed.startsWith('To ') && trimmed.length <= 48) {
    const target = trimmed.slice(3).trim();
    if (target) {
      return uiLocale === 'zh-TW' ? `傳送給 ${target}` : `发给 ${target}`;
    }
  }

  const firstCode = trimmed.charCodeAt(0);
  if (firstCode >= 48 && firstCode <= 57) {
    const tasksMatch = FRACTION_TASKS_DONE_RE.exec(trimmed);
    if (tasksMatch) {
      return uiLocale === 'zh-TW'
        ? `已完成 ${tasksMatch[1]} / ${tasksMatch[2]} 項任務`
        : `已完成 ${tasksMatch[1]} / ${tasksMatch[2]} 项任务`;
    }
    const fracMatch = FRACTION_OF_RE.exec(trimmed);
    if (fracMatch) {
      return `${fracMatch[1]} / ${fracMatch[2]}`;
    }
  }

  if (trimmed.endsWith(' (you)')) {
    const youMatch = YOU_SUFFIX_RE.exec(trimmed);
    if (youMatch) {
      return `${youMatch[1]}（你）`;
    }
  }

  return null;
}
