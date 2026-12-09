import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, ShieldCheck, Bot, X } from 'lucide-react'
import TopBar from './components/TopBar'
import LeftPanel from './components/LeftPanel'
import Canvas from './components/Canvas'
import Inspector from './components/Inspector'
import BottomPanel, { MIN_HEIGHT as BOTTOM_MIN_HEIGHT, OPEN_HEIGHT as BOTTOM_OPEN_HEIGHT } from './components/BottomPanel'
import ResizeHandle from './components/ResizeHandle'
import ArchitectureAssistant from './components/ArchitectureAssistant'
import { initialNodes, initialEdges } from './data/graph'
import ErrorBoundary from './components/ErrorBoundary'
import { useGraphHistory } from './lib/useGraphHistory'
import { CATEGORIES, PORT_TYPES } from './lib/theme'
import { makeId } from './lib/ids'
import { validateGraph } from './lib/watchdog/validateGraph'
import { countEvent, error as watchdogError, info as watchdogInfo, log as watchdogLog, recordAction, registerSimulations } from './lib/watchdog/watchdog'
import bg from './assets/bg.png'

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const GRAPH_OPTIONS = { categories: new Set(Object.keys(CATEGORIES)), portTypes: new Set(Object.keys(PORT_TYPES)) }

// Dev-only: used by window.__watchdog.simulate.crashRender() to test the ErrorBoundary.
function CrashOnRender() {
  throw new Error('Simulated render crash')
}

export default function App() {
  const { graph, canUndo, canRedo, commit, beginTransaction, commitTransaction, replacePresent, undo, redo } = useGraphHistory(initialNodes, initialEdges)
  const { nodes, edges } = graph
  const nodesRef = useRef(nodes)
  const edgesRef = useRef(edges)
  const moveBeforeSnapshot = useRef(null)
  const [selectedId, setSelectedId] = useState(null)
  const [selectedIds, setSelectedIds] = useState([])
  const [view, setView] = useState({ x: 30, y: 20, k: 0.9 })
  const [bottomHeight, setBottomHeight] = useState(BOTTOM_MIN_HEIGHT)
  const [leftWidth, setLeftWidth] = useState(264)
  const [rightWidth, setRightWidth] = useState(288)
  const [activePanel, setActivePanel] = useState(null)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [draggedNode, setDraggedNode] = useState(null)
  const [bottomTab, setBottomTab] = useState('Terraform')
  const [simulateCrash, setSimulateCrash] = useState(false)
  const loggedFindings = useRef(new Set())
  const announced = useRef(false)

  // Render-storm detector: a healthy drag stays well under these rates.
  useEffect(() => { countEvent('render:App', { limit: 200, errorLimit: 600, message: 'App is re-rendering excessively' }) })

  // Refs mirror the reducer graph so pointer frames and keyboard actions never use stale arrays.
  useEffect(() => { nodesRef.current = nodes }, [nodes])
  useEffect(() => { edgesRef.current = edges }, [edges])

  // Operation guard: every graph change is validated first. An invalid result is rejected and logged
  // instead of reaching the canvas (where it used to crash rendering).
  const commitGraph = useCallback((nextNodes, nextEdges = edgesRef.current, op = 'commit') => {
    const fatal = validateGraph(nextNodes, nextEdges, GRAPH_OPTIONS).filter((issue) => issue.severity === 'error')
    if (fatal.length) {
      watchdogError('op-guard', `Rejected "${op}": ${fatal.map((issue) => issue.message).join(' | ')}`, { codes: fatal.map((issue) => issue.code) })
      return false
    }
    recordAction(op)
    countEvent('commit', { limit: 40, message: 'Graph commit storm' })
    moveBeforeSnapshot.current = null
    nodesRef.current = nextNodes
    edgesRef.current = nextEdges
    commit(nextNodes, nextEdges)
    return true
  }, [commit])

  const performUndo = useCallback(() => {
    moveBeforeSnapshot.current = null
    undo()
  }, [undo])

  const performRedo = useCallback(() => {
    moveBeforeSnapshot.current = null
    redo()
  }, [redo])

  useEffect(() => {
    const onKeyDown = (event) => {
      if (!(event.ctrlKey || event.metaKey)) return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      const key = event.key.toLowerCase()
      if (key === 'z' && event.shiftKey) {
        event.preventDefault()
        performRedo()
      } else if (key === 'z') {
        event.preventDefault()
        performUndo()
      } else if (key === 'y') {
        event.preventDefault()
        performRedo()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [performRedo, performUndo])

  const selectMany = useCallback((ids) => {
    setSelectedIds(ids)
    setSelectedId(ids.at(-1) ?? null)
  }, [])

  const deleteNodes = useCallback((ids) => {
    const removed = new Set(ids)
    const nextNodes = nodesRef.current.filter((node) => !removed.has(node.id))
    const nextEdges = edgesRef.current.filter((edge) => !removed.has(edge.from[0]) && !removed.has(edge.to[0]))
    if (!commitGraph(nextNodes, nextEdges, 'deleteNodes')) return
    setSelectedIds((current) => current.filter((id) => !removed.has(id)))
    setSelectedId((current) => removed.has(current) ? null : current)
  }, [commitGraph])

  // Delete/Backspace removes the selected graph objects, but never hijacks text editing.
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      const ids = selectedIds.length ? selectedIds : selectedId ? [selectedId] : []
      if (!ids.length) return
      event.preventDefault()
      deleteNodes(ids)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [deleteNodes, selectedId, selectedIds])

  const move = useCallback((id, x, y) => {
    // Keep pointer movement immediate; commit its single history step when the drag ends.
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      watchdogError('op-guard', `Rejected "move": non-finite position (${x}, ${y}) for node "${id}".`)
      return
    }
    if (!moveBeforeSnapshot.current) moveBeforeSnapshot.current = beginTransaction()
    const nextNodes = nodesRef.current.map((node) => node.id === id ? { ...node, x, y } : node)
    nodesRef.current = nextNodes
    replacePresent(nextNodes, edgesRef.current)
  }, [beginTransaction, replacePresent])

  const finishMoveGesture = useCallback(() => {
    if (!moveBeforeSnapshot.current) return
    commitTransaction(moveBeforeSnapshot.current, nodesRef.current, edgesRef.current)
    moveBeforeSnapshot.current = null
  }, [commitTransaction])

  // `id`, `rows` and `w` are optional overrides so callers (e.g. "connect to a suggested node") can
  // create a node whose ports they already know, and then connect to it safely.
  const addNode = useCallback(({ category, title, position, preview = false, id: givenId, rows: givenRows, w: givenWidth }) => {
    if (preview) return null
    const id = givenId ?? makeId(category)
    const makeRow = (label, value = '', direction, type) => ({ label, ...(value ? { value } : {}), ...(direction === 'in' ? { in: type } : direction === 'out' ? { out: type } : {}) })
    const templates = {
      container: [makeRow('Name', title.toLowerCase().replace(/[^a-z0-9]+/g, '_')), makeRow('Image', 'nginx:stable'), makeRow('Ports', '80:80'), makeRow('Network', '', 'in', 'network'), makeRow('Service', '', 'out', 'service')],
      networking: [makeRow('Name', title.toLowerCase().replace(/[^a-z0-9]+/g, '_')), makeRow('Driver', 'bridge'), makeRow('Network', '', 'out', 'network')],
      database: [makeRow('Image', `${title.toLowerCase()}:latest`), makeRow('Port', '5432'), makeRow('Network', '', 'in', 'network'), makeRow('Volume', '', 'in', 'volume'), makeRow('Secret', '', 'in', 'secret'), makeRow('Connection', '', 'out', 'connection')],
      storage: [makeRow('Name', title.toLowerCase().replace(/[^a-z0-9]+/g, '_')), makeRow('Driver', 'local'), makeRow('Volume', '', 'out', 'volume')],
      security: [makeRow('Name', title), makeRow('Source', 'private network'), makeRow('Rule', '', 'out', 'rule')],
      app: [makeRow('Image', `${title.toLowerCase()}:latest`), makeRow('Network', '', 'in', 'network'), makeRow('Upstream', '', 'in', 'service'), makeRow('Port', '', 'out', 'port')],
      io: [makeRow('Name', title), makeRow('Value', 'configure me'), makeRow('Reference', '', 'out', 'secret')],
      logic: [makeRow('Purpose', title), makeRow('Service', '', 'out', 'service')],
    }
    const node = { id, title, category, x: position?.x ?? 120 + (nodesRef.current.length % 4) * 270, y: position?.y ?? 100 + (nodesRef.current.length % 3) * 190, w: givenWidth ?? (category === 'container' ? 230 : 220), status: 'ok', rows: givenRows ?? templates[category] ?? templates.logic }
    if (!commitGraph([...nodesRef.current, node], edgesRef.current, 'addNode')) return null
    setSelectedId(id)
    setSelectedIds([id])
    return id
  }, [commitGraph])

  const addPortRule = useCallback((nodeId, action) => {
    const nextNodes = nodesRef.current.map((node) => {
      if (node.id !== nodeId) return node
      const portLabel = `${action === 'allow' ? 'Allow' : 'Deny'} port`
      const rule = { label: portLabel, value: action === 'allow' ? '443/tcp' : '0.0.0.0/0', out: 'rule' }
      return { ...node, rows: node.rows.some((row) => row.label === portLabel) ? node.rows : [...node.rows, rule] }
    })
    commitGraph(nextNodes, undefined, 'addPortRule')
  }, [commitGraph])

  const addContainerPort = useCallback((nodeId) => {
    const nextNodes = nodesRef.current.map((node) => {
      if (node.id !== nodeId) return node
      const index = node.rows.filter((row) => row.out === 'port').length + 1
      return { ...node, rows: [...node.rows, { label: `Port output ${index}`, value: '8080/tcp', out: 'port' }] }
    })
    commitGraph(nextNodes, undefined, 'addContainerPort')
  }, [commitGraph])

  const addEdge = useCallback((edge) => {
    const exists = edgesRef.current.some((item) => item.from[0] === edge.from[0] && item.from[1] === edge.from[1] && item.to[0] === edge.to[0] && item.to[1] === edge.to[1])
    if (!exists) commitGraph(nodesRef.current, [...edgesRef.current, edge], 'addEdge')
  }, [commitGraph])

  // Live graph health: errors are rejected before commit, so what shows here is mostly warnings (cycles, shared inputs...).
  const graphFindings = useMemo(() => validateGraph(nodes, edges, GRAPH_OPTIONS), [nodes, edges])

  // Report each finding once while it persists; report it again if it comes back.
  useEffect(() => {
    if (!announced.current) {
      announced.current = true
      watchdogInfo('app', `Project opened with ${nodes.length} nodes and ${edges.length} connections.`)
    }
    const current = new Set()
    for (const finding of graphFindings) {
      const key = `${finding.code}:${finding.message}`
      current.add(key)
      if (!loggedFindings.current.has(key)) watchdogLog(finding.severity === 'error' ? 'error' : 'warn', 'graph', finding.message)
    }
    loggedFindings.current = current
  }, [graphFindings, nodes.length, edges.length])

  const issues = useMemo(() => {
    const findings = nodes.filter((node) => node.issues).flatMap((node) => node.issues.map((message) => ({ node: node.title, title: message, suggestion: message, severity: node.status === 'error' ? 'high' : 'medium' })))
    const hasDatabase = nodes.some((node) => node.category === 'database')
    const hasFirewall = nodes.some((node) => node.title.toLowerCase().includes('firewall'))
    if (hasDatabase && !hasFirewall) findings.push({ node: 'Architecture', title: 'Database has no firewall rule.', suggestion: 'Add a firewall rule that allows only the application network to reach the database port.', severity: 'high' })
    if (nodes.some((node) => node.category === 'container' && !node.rows?.some((row) => /memory|cpu|limit/i.test(row.label)))) findings.push({ node: 'Containers', title: 'A container has no resource limits.', suggestion: 'Define CPU and memory limits to reduce noisy-neighbor risk.', severity: 'medium' })
    for (const finding of graphFindings) {
      const owner = finding.nodeId ? nodes.find((node) => node.id === finding.nodeId)?.title ?? finding.nodeId : 'Graph'
      findings.push({ node: owner, title: finding.message, suggestion: finding.hint ?? 'Review and fix this connection.', severity: finding.severity === 'error' ? 'high' : 'medium' })
    }
    return findings
  }, [nodes, graphFindings])

  const warnings = issues.filter((issue) => issue.severity === 'medium').length
  const errors = issues.filter((issue) => issue.severity === 'high').length
  const navigateTo = (panel) => { setActivePanel(panel); setBottomHeight(300); if (panel === 'security') setBottomTab('Security') }

  const toggleGroup = (id) => {
    const existing = nodesRef.current.find((node) => node.id === id)
    if (existing) { setSelectedId(id); setSelectedIds([id]); return }
    const group = { id, title: id, category: 'logic', x: 150 + nodesRef.current.length * 18, y: 100 + nodesRef.current.length * 18, w: 250, status: 'ok', rows: [{ label: 'Purpose', value: 'Group related services' }, { label: 'Service', out: 'service' }] }
    if (!commitGraph([...nodesRef.current, group], edgesRef.current, 'addGroup')) return
    setSelectedId(id)
    setSelectedIds([id])
  }

  // Dev only: window.__watchdog.simulate.* triggers each failure class so the watchdog can be checked by hand.
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined
    const relay = (id, x) => ({ id, title: id, category: 'logic', x, y: 560, w: 200, status: 'ok', rows: [{ label: 'In', in: 'service' }, { label: 'Out', out: 'service' }] })
    registerSimulations({
      brokenEdge: () => commitGraph(nodesRef.current, [...edgesRef.current, { id: 'sim-broken', from: ['ghost-node', 'Network'], to: ['api', 'Network'] }], 'simulate:brokenEdge'),
      typeMismatch: () => commitGraph(nodesRef.current, [...edgesRef.current, { id: 'sim-mismatch', from: ['secret', 'Secret'], to: ['postgres', 'Network'] }], 'simulate:typeMismatch'),
      nanNode: () => commitGraph(nodesRef.current.map((node, index) => index === 0 ? { ...node, x: NaN } : node), edgesRef.current, 'simulate:nanNode'),
      cycle: () => commitGraph([...nodesRef.current, relay('loop-a', 60), relay('loop-b', 300)], [...edgesRef.current,
        { id: 'sim-cycle-1', from: ['loop-a', 'Out'], to: ['loop-b', 'In'] },
        { id: 'sim-cycle-2', from: ['loop-b', 'Out'], to: ['loop-a', 'In'] }], 'simulate:cycle'),
      deleteAll: () => deleteNodes(nodesRef.current.map((node) => node.id)),
      commitStorm: () => { for (let i = 0; i < 60; i += 1) commitGraph(nodesRef.current.map((node, index) => index === 0 ? { ...node, x: node.x + 1 } : node), edgesRef.current, 'simulate:commitStorm') },
      crashRender: () => setSimulateCrash(true),
    })
  }, [commitGraph, deleteNodes])

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" style={{ backgroundImage: `url(${bg})`, backgroundSize: 'cover', backgroundPosition: 'center' }}>
      <TopBar warnings={warnings} errors={errors} onUndo={performUndo} onRedo={performRedo} canUndo={canUndo} canRedo={canRedo} onExport={() => { setBottomTab('Terraform'); setBottomHeight(BOTTOM_OPEN_HEIGHT) }} onNavigate={navigateTo} />
      <div className="flex min-h-0 flex-1">
        <LeftPanel width={leftWidth} onAddNode={addNode} onDragNode={setDraggedNode} />
        <ResizeHandle label="Resize node library" onResize={(delta, reset) => setLeftWidth(reset ? 264 : clamp(leftWidth + delta, 200, 420))} />
        <main className="relative min-w-0 flex-1">
          <ErrorBoundary label="the canvas" resetKey={nodes} onUndo={performUndo} onReset={() => setSimulateCrash(false)}>
          {simulateCrash && <CrashOnRender />}
          <Canvas nodes={nodes} edges={edges} selectedId={selectedId} selectedIds={selectedIds} onSelect={setSelectedId} onSelectMany={selectMany} onDeleteNodes={deleteNodes} onMove={move} onMoveEnd={finishMoveGesture} onAddNode={addNode} onAddEdge={addEdge} onFirewallRule={addPortRule} onContainerPort={addContainerPort} draggedNode={draggedNode} view={view} setView={setView} />
          </ErrorBoundary>
          {assistantOpen && <ArchitectureAssistant nodes={nodes} edges={edges} onClose={() => setAssistantOpen(false)} onOpenSecurity={() => { navigateTo('security'); setAssistantOpen(false) }} />}
          {!assistantOpen && <button onClick={() => setAssistantOpen(true)} className="absolute bottom-4 left-4 z-30 flex items-center gap-2 rounded-full border border-violet-300/25 bg-[#17171d]/95 px-3 py-2 text-xs font-semibold text-violet-100 shadow-xl hover:bg-[#23232b]" aria-label="Open architecture assistant"><Bot size={16} /> Assistant</button>}
          <div className="absolute right-3 top-3 z-20 flex gap-1 rounded-lg border border-white/10 bg-[#101014]/90 p-1 shadow-lg backdrop-blur">
            <button onClick={() => toggleGroup('Frontend stack')} className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] text-[#c8c8d2] hover:bg-white/10"><Plus size={13} /> Group</button>
            <button onClick={() => navigateTo('security')} className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] text-[#c8c8d2] hover:bg-white/10"><ShieldCheck size={13} /> Security</button>
          </div>
        </main>
        <ResizeHandle label="Resize properties panel" onResize={(delta, reset) => setRightWidth((current) => reset ? 288 : clamp(current - delta, 240, 440))} />
        <div style={{ width: rightWidth }} className="min-w-[240px] max-w-[440px] shrink-0"><Inspector node={nodes.find((node) => node.id === selectedId)} edges={edges} /></div>
      </div>
      <BottomPanel height={bottomHeight} setHeight={setBottomHeight} tab={bottomTab} setTab={setBottomTab} nodes={nodes} issues={issues} />
      {activePanel && <div className="absolute right-4 top-16 z-40 w-[min(420px,calc(100%-32px))] rounded-xl border border-white/10 bg-[#111115]/95 p-4 shadow-2xl backdrop-blur">
        <div className="flex items-center justify-between"><h2 className="text-sm font-semibold capitalize text-white">{activePanel === 'assistant' ? 'AI architecture review' : activePanel}</h2><button onClick={() => setActivePanel(null)} className="rounded px-2 py-1 text-xs text-[#aaa] hover:bg-white/10" aria-label="Close panel"><X size={14} /></button></div>
        {activePanel === 'security' && <div className="mt-3 space-y-2">{issues.length ? issues.map((issue, index) => <div key={`${issue.node}-${index}`} className="rounded-lg bg-amber-300/10 p-3"><p className="text-xs font-semibold text-amber-100">{issue.severity.toUpperCase()} · {issue.node}</p><p className="mt-1 text-xs text-[#ccc]">{issue.title}</p><p className="mt-1 text-[11px] text-[#999]">{issue.suggestion}</p></div>) : <p className="text-xs text-emerald-300">No findings in the current graph.</p>}</div>}
        {activePanel === 'integrations' && <div className="mt-3 grid grid-cols-2 gap-2">{['GitHub', 'Traefik', 'Prometheus', 'Grafana'].map((name) => <button key={name} onClick={() => { addNode({ category: name === 'GitHub' ? 'io' : 'app', title: name }); setActivePanel(null) }} className="rounded-lg border border-white/10 bg-white/5 p-3 text-left text-xs text-white hover:bg-white/10">{name}<span className="mt-1 block text-[10px] text-[#888]">Add to graph</span></button>)}</div>}
        {activePanel === 'assistant' && <div className="mt-3 space-y-2">{issues.map((issue, index) => <p key={index} className="rounded-lg bg-white/5 p-2 text-xs text-[#ddd]">{issue.suggestion}</p>)}<p className="text-[10px] text-[#888]">Local rule-based review; no code is sent to an AI service.</p></div>}
      </div>}
    </div>
  )
}
