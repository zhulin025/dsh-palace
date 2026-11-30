/** 本地历史页面的数据，不进入 Core 或模型上下文。 */
export interface HistoryEntry { id: string; role: 'user' | 'assistant'; text: string; at: string; line: number }
export interface HistoryStatus {
  sessions: number; entries: number; syncing: boolean; paused: boolean
  lastSync: string | null; errors: number; skippedLines: number; excluded: number
}
export interface HistorySummary { key: string; title: string; project: string; updatedAt: string; count: number; excerpt: string }
export interface HistoryList { total: number; projects: string[]; sessions: HistorySummary[] }
export interface HistoryDetail { key: string; sessionId: string; source: string; project: string; title: string; updatedAt: string; entries: HistoryEntry[] }
