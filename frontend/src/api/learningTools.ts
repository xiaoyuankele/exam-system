import { request, requestResponse, writeJson, type LearningNetwork, type NetworkEdge, type OutlineDoc,
  type OutlineNode, type OutlinePreview } from './index'
import type { components } from './schema'

type Schemas = components['schemas']
const outlines = '/api/learning/outlines'

export function listOutlines(signal: AbortSignal) {
  return request<Schemas['OutlineList']>(outlines, { signal })
}

export function previewOutline(file: File, target?: string) {
  const query = new URLSearchParams({ filename: file.name })
  if (target) query.set('document_id', target)
  return request<OutlinePreview>(outlines + '/preview?' + query, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file,
  })
}

export function commitOutline(id: string) {
  return request<OutlineDoc>(outlines + '/previews/' + encodeURIComponent(id) + '/commit', { method: 'POST' })
}

export function getOutlineDocument(id: string, version: string | null, signal?: AbortSignal) {
  return request<Schemas['OutlineDetail']>(outlines + '/' + encodeURIComponent(id)
    + (version ? '?version=' + encodeURIComponent(version) : ''), { signal })
}

export function linkOutlineConcept(id: string, node: string, body: Schemas['OutlineLinkInput']) {
  return writeJson<OutlineNode>(outlines + '/' + encodeURIComponent(id) + '/nodes/' + encodeURIComponent(node) + '/concept', 'PUT', body)
}

const network = '/api/learning/network'
export function getLearningNetwork(signal: AbortSignal) {
  return request<LearningNetwork>(network, { signal })
}

export function addNetworkLink(body: Schemas['NetworkLinkInput']) {
  return writeJson<NetworkEdge>(network + '/links', 'POST', body)
}

export async function deleteNetworkLink(id: string) {
  await requestResponse(network + '/links/' + encodeURIComponent(id), { method: 'DELETE' })
}

export function getStrategy(minutes: number, signal: AbortSignal) {
  return request<Schemas['StudyStrategy']>('/api/learning/strategy?minutes=' + minutes, { signal })
}
