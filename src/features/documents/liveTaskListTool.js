// Editor.js owns the block. The editor's Vue tree renders into the empty
// holder so every list shares the current Pinia session and router.
export class LiveTaskListTool {
  static get toolbox() {
    return {
      title: 'Live task list',
      icon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 2 2 4-5m3 3h9M3 16l2 2 4-5m3 3h9"/></svg>',
    }
  }

  static get enableLineBreaks() {
    return true
  }

  constructor({ data, config, block }) {
    this.key = Symbol()
    this.config = config
    this.block = block
    this.data = { source: String(data?.source ?? ''), label: String(data?.label ?? '') }
  }

  render() {
    this.root = document.createElement('div')
    this.root.contentEditable = 'false'
    // Refreshes and completions don't edit the containing document.
    this.root.dataset.mutationFree = 'true'
    this.root.addEventListener('keydown', (event) => event.stopPropagation())
    return this.root
  }

  rendered() {
    this.config.connect(this)
  }

  select(source, label) {
    if (source === this.data.source) return
    this.config.checkpoint()
    this.data = { source, label }
    this.block.dispatchChange()
  }

  save() {
    return this.data
  }

  removed() {
    this.config.disconnect(this)
  }

  destroy() {
    this.removed()
  }
}
