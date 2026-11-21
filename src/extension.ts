import * as vscode from 'vscode'

export function activate(ctx: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('Inline Review')
  ctx.subscriptions.push(log)
}

export function deactivate(): void {}
