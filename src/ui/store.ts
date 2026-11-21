import * as vscode from 'vscode'
import { GitRaw } from '../git/git'
import { ReviewModel, type FileReview } from '../review/model'

const DOC_DEBOUNCE_MS = 150
const REPO_DEBOUNCE_MS = 300

interface GitApiRepository {
  rootUri: vscode.Uri
  state: { onDidChange: vscode.Event<void> }
}
interface GitApi {
  git: { path: string }
  repositories: GitApiRepository[]
  onDidOpenRepository: vscode.Event<GitApiRepository>
  onDidCloseRepository: vscode.Event<GitApiRepository>
}

export const config = () => vscode.workspace.getConfiguration('inlineReview')
export const enabled = () => config().get<boolean>('enabled', true)

/**
 * The VS Code side of the model: finds repositories, follows documents, the index and the
 * disk, and keeps one FileReview per open document. Everything else listens to onDidChange.
 */
export class ReviewStore implements vscode.Disposable {
  readonly model = new ReviewModel()
  private reviews = new Map<string, FileReview>()
  private timers = new Map<string, NodeJS.Timeout>()
  private disposables: vscode.Disposable[] = []
  private emitter = new vscode.EventEmitter<void>()
  readonly onDidChange = this.emitter.event
  private gitPath = 'git'

  constructor(private log: vscode.OutputChannel) {}

  async init(): Promise<void> {
    const api = await this.gitApi()
    if (api) {
      this.gitPath = api.git.path || 'git'
      for (const r of api.repositories) await this.addRepo(r)
      this.disposables.push(
        api.onDidOpenRepository((r) => void this.addRepo(r)),
        api.onDidCloseRepository((r) => {
          this.model.removeRepo(r.rootUri.fsPath)
          this.fire()
        }),
      )
    }
    // Fallback, and for repos the git extension hasn't opened yet
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      const root = await GitRaw.findRoot(f.uri.fsPath, this.gitPath)
      if (root && !this.model.roots().includes(root)) await this.model.addRepo(root, this.gitPath)
    }
    if (!this.model.roots().length) this.log.appendLine('No git repository in this workspace: Inline Review stays off.')
    const watcher = vscode.workspace.createFileSystemWatcher('**/*')
    const onFs = (uri: vscode.Uri) => {
      const at = this.model.locate(uri.fsPath)
      if (at && !at.rel.split('/').includes('.git')) this.scheduleRepo(at.root)
    }
    this.disposables.push(
      watcher,
      watcher.onDidCreate(onFs),
      watcher.onDidDelete(onFs),
      watcher.onDidChange(onFs),
      vscode.workspace.onDidChangeTextDocument((e) => this.scheduleDoc(e.document)),
      vscode.workspace.onDidOpenTextDocument((d) => this.scheduleDoc(d)),
      vscode.workspace.onDidCloseTextDocument((d) => {
        this.reviews.delete(d.uri.toString())
        this.fire()
      }),
      vscode.window.onDidChangeWindowState((w) => {
        if (w.focused) for (const r of this.model.roots()) this.scheduleRepo(r)
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('inlineReview')) void this.refreshAll()
      }),
    )
    await this.refreshAll()
  }

  private async gitApi(): Promise<GitApi | undefined> {
    try {
      const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>('vscode.git')
      if (!ext) return undefined
      const exp = ext.isActive ? ext.exports : await ext.activate()
      return exp.getAPI(1)
    } catch (err) {
      this.log.appendLine('Git extension unavailable: ' + String(err))
      return undefined
    }
  }

  private async addRepo(r: GitApiRepository): Promise<void> {
    const root = (await GitRaw.findRoot(r.rootUri.fsPath, this.gitPath)) ?? r.rootUri.fsPath
    await this.model.addRepo(root, this.gitPath)
    this.disposables.push(r.state.onDidChange(() => this.scheduleRepo(root)))
    await this.refreshRepo(root)
  }

  review(uri: vscode.Uri): FileReview | undefined {
    return this.reviews.get(uri.toString())
  }

  private schedule(key: string, ms: number, fn: () => Promise<void>): void {
    clearTimeout(this.timers.get(key))
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key)
        fn().catch((err) => this.log.appendLine(String(err)))
      }, ms),
    )
  }

  scheduleDoc(doc: vscode.TextDocument): void {
    if (doc.uri.scheme !== 'file') return
    this.schedule('doc:' + doc.uri.toString(), DOC_DEBOUNCE_MS, () => this.refreshDoc(doc))
  }

  scheduleRepo(root: string): void {
    this.schedule('repo:' + root, REPO_DEBOUNCE_MS, () => this.refreshRepo(root))
  }

  async refreshDoc(doc: vscode.TextDocument): Promise<void> {
    if (!enabled() || doc.isClosed) return
    const version = doc.version
    const max = config().get<number>('maxFileSizeKB', 1024) * 1024
    const rev = await this.model.review(doc.uri.fsPath, doc.getText(), max)
    if (doc.version !== version) return // a newer refresh is scheduled
    const key = doc.uri.toString()
    if (rev) this.reviews.set(key, rev)
    else this.reviews.delete(key)
    this.fire()
  }

  async refreshRepo(root: string): Promise<void> {
    if (!enabled()) return
    await this.model.refreshRepo(root)
    await Promise.all(
      vscode.workspace.textDocuments
        .filter((d) => d.uri.scheme === 'file' && this.model.locate(d.uri.fsPath)?.root === root)
        .map((d) => this.refreshDoc(d)),
    )
    this.fire()
  }

  async refreshAll(): Promise<void> {
    if (!enabled()) {
      this.reviews.clear()
      this.fire()
      return
    }
    for (const root of this.model.roots()) await this.refreshRepo(root)
  }

  /** Pending changes anywhere: listed files plus unsaved edits in open documents. */
  hasPending(): boolean {
    if (!enabled()) return false
    return this.model.pendingFiles().length > 0 || [...this.reviews.values()].some((r) => r.hunks.length > 0)
  }

  private fire(): void {
    const ed = vscode.window.activeTextEditor
    const rev = ed && this.review(ed.document.uri)
    void vscode.commands.executeCommand('setContext', 'inlineReview.hasPending', this.hasPending())
    void vscode.commands.executeCommand(
      'setContext',
      'inlineReview.fileHasPending',
      !!rev && (rev.hunks.length > 0 || rev.status === 'binary' || rev.status === 'tooLarge'),
    )
    this.emitter.fire()
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    for (const d of this.disposables) d.dispose()
    this.emitter.dispose()
  }
}
