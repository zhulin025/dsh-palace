export interface ProjectEvidence { id: string; text: string; source: string; role: 'user' | 'assistant' | 'collector'; cardId?: string }
export interface ProjectFeature { text: string; evidence: { id: string; quote: string }[] }
export interface ProjectProfile { summary: string; category: string; features: ProjectFeature[]; model: string; fingerprint: string; at: string }
export interface ProjectRecord { key: string; cellId: string; title: string; category: string; cover?: string; sources: string[]; evidence: ProjectEvidence[]; totalEvidence: number; fingerprint: string; profile?: ProjectProfile }
export interface Collision { strength?: 'strong' | 'medium'; reason?: string; analyst?: string; id: string; from: string; to: string; title: string; idea: string; firstStep: string; risk: string; evidence: { project: string; id: string; quote: string }[]; fingerprints: string[]; status: 'candidate' | 'accepted' | 'dismissed'; linkId?: string; at: string }
export interface ProjectState { fusionGroups?: FusionGroup[]; schema: 1; collector?: string; groups: string[]; projects: ProjectRecord[]; collisions: Collision[]; model: string; collisionCursor?: number; merges?: Record<string, string>; updatedAt: string }
export interface ProjectView extends ProjectState { busy: boolean; phase: string; error: string; completed: number; total: number; models: string[] }

export interface FusionGroup {
  id: string; title: string; members: { project: string; fingerprint: string; role: string }[]
  reason: string; idea: string; firstStep: string; risk: string
  strength: 'strong' | 'medium'; evidence: { project: string; id: string; quote: string }[]
  status: 'candidate' | 'accepted' | 'dismissed'; at: string
}
export function currentFusion(group: FusionGroup, projects: ProjectRecord[]): boolean {
  return group.members.every(m => projects.some(p => p.key === m.project && p.fingerprint === m.fingerprint))
}
