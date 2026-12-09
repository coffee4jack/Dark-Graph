import { useMemo, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'motion/react'
import { Search, ChevronRight, Plus, X, Box, Grip, Network, ShieldCheck, Database, HardDrive, Server, ArrowLeftRight, Boxes } from 'lucide-react'
import { CATEGORIES } from '../lib/theme'
import { catalog } from '../data/graph'

const iconByCategory = { container: Box, networking: Network, security: ShieldCheck, database: Database, storage: HardDrive, app: Server, io: ArrowLeftRight, logic: Boxes }

export default function LeftPanel({ width = 264, onAddNode, onDragNode }) {
  const [q, setQ] = useState('')
  const searchInput = useRef(null)
  // Categories start collapsed; a search still shows every match.
  const [expanded, setExpanded] = useState({})
  const filtered = useMemo(() => Object.entries(CATEGORIES).map(([key, category]) => ({
    key,
    category,
    items: (catalog[key] || []).filter((item) => item.toLowerCase().includes(q.toLowerCase())),
  })).filter((group) => group.items.length), [q])

  const startDrag = (event, category, title) => {
    event.dataTransfer.effectAllowed = 'copy'
    event.dataTransfer.setData('application/dark-graph-node', JSON.stringify({ category, title }))
    event.dataTransfer.setData('text/plain', title)
    onDragNode?.({ category, title })
  }

  return (
    <aside style={{ width }} className="flex min-w-[200px] max-w-[420px] shrink-0 flex-col overflow-hidden border-r" aria-label="Node library">
      <div className="p-3">
        <label className="flex items-center gap-2 rounded-md bg-black/40 px-2.5 py-2 ring-1 ring-white/10 focus-within:ring-[#8b7cf6]">
          <Search size={14} className="text-[#5f5f6b]" />
          <input ref={searchInput} aria-label="Search node library" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search nodes" className="w-full bg-transparent text-[12.5px] outline-none placeholder:text-[#5f5f6b]" />
          <button type="button" aria-label="Clear search" title="Clear search" onClick={() => { setQ(''); searchInput.current?.focus() }} className={`rounded p-1 text-[#9a9aa6] transition-colors hover:bg-white/10 hover:text-white ${q ? 'visible' : 'invisible'}`}>
            <X size={13} />
          </button>
        </label>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {filtered.map(({ key, category, items }) => {
          const open = q ? true : Boolean(expanded[key])
          const Icon = iconByCategory[key] || Box
          return (
            <section key={key} className="mb-1">
              <button onClick={() => setExpanded((state) => ({ ...state, [key]: !state[key] }))} aria-expanded={open} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] font-medium hover:bg-white/5">
                <ChevronRight size={13} className="text-[#5f5f6b] transition-transform" style={{ transform: open ? 'rotate(90deg)' : 'none' }} />
                <Icon size={14} color={category.color} />
                <span className="flex-1">{category.label}</span>
                <span className="font-code text-[10.5px] text-[#5f5f6b]">{items.length}</span>
              </button>
              <AnimatePresence initial={false}>
                {open && <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18 }} className="overflow-hidden">
                  {items.map((title) => <button key={title} type="button" draggable onDragStart={(event) => startDrag(event, key, title)} onDragEnd={() => onDragNode?.(null)} onClick={() => onAddNode?.({ category: key, title })} className="group ml-[22px] flex w-[calc(100%-22px)] cursor-grab items-center gap-2 rounded-md border-l-2 py-1.5 pl-3 pr-2 text-left text-[12px] text-[#b8b8c2] hover:bg-white/5 hover:text-white active:cursor-grabbing" style={{ borderColor: `${category.color}55` }} title={`Drag ${title} onto the canvas`}>
                    <Grip size={12} className="shrink-0 text-[#5f5f6b] group-hover:text-white" />
                    <span className="flex-1">{title}</span>
                    <Plus size={13} className="opacity-0 transition-opacity group-hover:opacity-100" style={{ color: category.color }} />
                  </button>)}
                </motion.div>}
              </AnimatePresence>
            </section>
          )
        })}
      </div>
      <div className="border-t px-3 py-2 text-[10px] text-[#777783]">Drag a node to canvas · click to add</div>
    </aside>
  )
}
