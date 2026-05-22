const vscode = require('vscode');
const { exec } = require('child_process');

function activate(context) {
    // --- Status Bar Button ---
    const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    statusBarItem.text = "$(github) GitHub";
    statusBarItem.tooltip = "Click to open GitHub & Git Commands";
    statusBarItem.command = "githubSidebar.focus";
    statusBarItem.show();
    context.subscriptions.push(statusBarItem);

    // --- Focus Command ---
    const focusCommand = vscode.commands.registerCommand('githubSidebar.focus', () => {
        vscode.commands.executeCommand('github-webview.focus');
    });
    context.subscriptions.push(focusCommand);

    // --- Register Webview Providers ---
    const githubProvider = new GithubWebviewProvider();
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('github-webview', githubProvider)
    );

    const gitCommandsProvider = new GitCommandsWebviewProvider();
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('git-buttons-webview', gitCommandsProvider)
    );
    
    // --- Configuration Watcher ---
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('githubSidebar.customCommands')) {
            gitCommandsProvider.refresh();
        }
    }));
}

// --- GITHUB BROWSER WEBVIEW ---
class GithubWebviewProvider {
    async resolveWebviewView(webviewView) {
        webviewView.webview.options = { enableScripts: true };
        const url = await this.getGitHubUrl();
        
        webviewView.webview.html = `
            <!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <style>
                    body {
                        padding: 15px;
                        font-family: var(--vscode-font-family);
                        text-align: center;
                        display: flex;
                        flex-direction: column;
                        align-items: center;
                        gap: 15px;
                        margin-top: 20px;
                        background-color: transparent;
                        color: var(--vscode-foreground);
                    }
                    button {
                        background-color: var(--vscode-button-background);
                        color: var(--vscode-button-foreground);
                        border: none;
                        padding: 10px 16px;
                        cursor: pointer;
                        border-radius: 4px;
                        font-size: 13px;
                        font-weight: bold;
                        width: 100%;
                        transition: background-color 0.2s;
                    }
                    button:hover { 
                        background-color: var(--vscode-button-hoverBackground); 
                    }
                    .url { 
                        color: var(--vscode-textLink-foreground); 
                        font-size: 12px; 
                        word-wrap: break-word; 
                        user-select: all;
                    }
                    .repo-info {
                        margin-bottom: 5px;
                    }
                </style>
            </head>
            <body>
                <div class="repo-info">
                    <span style="font-size: 12px; color: var(--vscode-descriptionForeground);">Detected Repository:</span><br>
                    <span class="url">${url}</span>
                </div>
                
                <button id="open-github-btn">Open GitHub inside VS Code</button>

                <script>
                    const vscode = acquireVsCodeApi();
                    document.getElementById('open-github-btn').addEventListener('click', () => {
                        vscode.postMessage({ type: 'openInBrowser', url: '${url}' });
                    });
                </script>
            </body>
            </html>
        `;

        webviewView.webview.onDidReceiveMessage(message => {
            if (message.type === 'openInBrowser') {
                vscode.commands.executeCommand('simpleBrowser.show', message.url);
            }
        });
    }

    getGitHubUrl() {
        return new Promise((resolve) => {
            const workspaceFolders = vscode.workspace.workspaceFolders;
            if (!workspaceFolders) return resolve('https://github.com');

            exec('git config --get remote.origin.url', { cwd: workspaceFolders[0].uri.fsPath }, (err, stdout) => {
                if (err || !stdout) return resolve('https://github.com');
                
                let url = stdout.trim();
                if (url.startsWith('git@github.com:')) {
                    url = url.replace('git@github.com:', 'https://github.com/');
                }
                if (url.endsWith('.git')) {
                    url = url.slice(0, -4);
                }
                resolve(url);
            });
        });
    }
}

// --- GIT COMMAND BUTTONS WEBVIEW ---
class GitCommandsWebviewProvider {
    constructor() {
        this._view = undefined;
    }

    resolveWebviewView(webviewView) {
        this._view = webviewView;
        webviewView.webview.options = { enableScripts: true };

        this.updateHtml();

        webviewView.webview.onDidReceiveMessage(async message => {
            switch (message.type) {
                case 'runCommand':
                    let cmd = message.command;
                    if (cmd.includes('{input}')) {
                        const userInput = await vscode.window.showInputBox({
                            prompt: 'Enter value',
                            placeHolder: 'e.g. feature-branch-name',
                            ignoreFocusOut: true
                        });
                        if (!userInput) return; 
                        cmd = cmd.replace('{input}', userInput);
                    }
                    this.runGitCommand(cmd);
                    setTimeout(() => this.sendBranchData(), 1500);
                    break;

                case 'addCustomButton':
                    this.promptForNewButton();
                    break;

                case 'deleteCustomButton':
                    this.deleteCustomButton(message.index);
                    break;

                case 'getBranchData':
                    this.sendBranchData();
                    break;

                case 'switchBranch':
                    this.runGitCommand(`git checkout ${message.branch}`);
                    setTimeout(() => this.sendBranchData(), 1500);
                    break;

                case 'unstageFiles':
                    this.runGitCommand('git reset HEAD');
                    break;

                case 'undoCommit':
                    const confirmUndo = await vscode.window.showWarningMessage(
                        'Are you sure you want to undo your last local commit? Your code changes will safely remain in your editor.',
                        { modal: true },
                        'Yes, Undo Commit'
                    );
                    if (confirmUndo === 'Yes, Undo Commit') {
                        this.runGitCommand('git reset --soft HEAD~1');
                    }
                    break;

                case 'discardChanges':
                    const confirmDiscard = await vscode.window.showWarningMessage(
                        'Warning: This will permanently delete all uncommitted changes in your working directory. This action cannot be undone. Do you want to proceed?',
                        { modal: true },
                        'Discard All Changes'
                    );
                    if (confirmDiscard === 'Discard All Changes') {
                        this.runGitCommand('git restore .');
                    }
                    break;
            }
        });
    }

    refresh() {
        if (this._view) {
            this.updateHtml();
            this.sendBranchData();
        }
    }

    async getGitBranchData() {
        return new Promise((resolve) => {
            const workspaceFolders = vscode.workspace.workspaceFolders;
            if (!workspaceFolders) return resolve({ current: '', list: [] });

            const cwd = workspaceFolders[0].uri.fsPath;
            exec('git branch --show-current || git rev-parse --abbrev-ref HEAD', { cwd }, (err, stdout) => {
                if (err) return resolve({ current: '', list: [] });
                const current = stdout.trim();

                exec('git branch --format="%(refname:short)"', { cwd }, (err2, stdout2) => {
                    if (err2) return resolve({ current, list: [] });
                    const list = stdout2.trim().split('\n').map(b => b.trim()).filter(Boolean);
                    resolve({ current, list });
                });
            });
        });
    }

    async sendBranchData() {
        if (!this._view) return;
        const branchData = await this.getGitBranchData();
        this._view.webview.postMessage({
            type: 'branchData',
            current: branchData.current,
            list: branchData.list
        });
    }

    async promptForNewButton() {
        try {
            const label = await vscode.window.showInputBox({
                title: 'Step 1 of 2: Button Name',
                prompt: 'Enter a short name for your new button',
                placeHolder: 'e.g. Commit All',
                ignoreFocusOut: true
            });
            if (!label || label.trim() === '') return;

            const command = await vscode.window.showInputBox({
                title: 'Step 2 of 2: Terminal Command',
                prompt: `What git command should the "${label}" button run?`,
                placeHolder: 'e.g. git commit -am "update"',
                ignoreFocusOut: true
            });
            if (!command || command.trim() === '') return;

            const config = vscode.workspace.getConfiguration('githubSidebar');
            const currentCommands = config.get('customCommands') || [];
            
            const updatedCommands = [...currentCommands, { 
                label: label.trim(), 
                command: command.trim() 
            }];
            
            await config.update('customCommands', updatedCommands, vscode.ConfigurationTarget.Global);
            vscode.window.showInformationMessage(`✅ Successfully added the "${label}" button!`);
        } catch (error) {
            vscode.window.showErrorMessage("Failed to add button: " + error.message);
        }
    }

    async deleteCustomButton(index) {
        const config = vscode.workspace.getConfiguration('githubSidebar');
        const currentCommands = config.get('customCommands') || [];
        
        if (index < 0 || index >= currentCommands.length) return;
        
        const label = currentCommands[index].label;

        const confirm = await vscode.window.showWarningMessage(
            `Are you sure you want to completely remove the "${label}" button?`,
            { modal: true },
            'Yes, Remove'
        );

        if (confirm === 'Yes, Remove') {
            const updatedCommands = [...currentCommands];
            updatedCommands.splice(index, 1);
            await config.update('customCommands', updatedCommands, vscode.ConfigurationTarget.Global);
        }
    }

    updateHtml() {
        if (!this._view) return;

        const config = vscode.workspace.getConfiguration('githubSidebar');
        const commands = config.get('customCommands') || [];

        const escapeHtml = (str) => {
            return str
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;")
                .replace(/'/g, "&#039;");
        };

        const buttonsHtml = commands.map((cmd, index) => {
            return `
                <div class="btn-wrapper">
                    <div class="btn-row">
                        <button class="git-btn" data-command="${escapeHtml(cmd.command)}" title="${escapeHtml(cmd.command)}">
                            ${escapeHtml(cmd.label)}
                        </button>
                        <button class="delete-btn" data-index="${index}" title="Remove ${escapeHtml(cmd.label)}">
                            &times;
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        this._view.webview.html = `
            <!DOCTYPE html>
            <html lang="en">
            <head>
                <meta charset="UTF-8">
                <style>
                    body {
                        padding: 12px;
                        font-family: var(--vscode-font-family);
                        background-color: transparent;
                        color: var(--vscode-foreground);
                    }
                    
                    /* BRANCH SELECTOR PANEL */
                    .branch-container {
                        display: flex;
                        align-items: center;
                        justify-content: space-between;
                        background-color: var(--vscode-editor-background);
                        border: 1px solid var(--vscode-panel-border);
                        border-radius: 4px;
                        padding: 6px 10px;
                        margin-bottom: 16px;
                    }
                    .branch-info {
                        display: flex;
                        align-items: center;
                        gap: 6px;
                        flex-grow: 1;
                    }
                    .branch-label {
                        font-size: 11px;
                        font-weight: bold;
                        color: var(--vscode-descriptionForeground);
                    }
                    .branch-select {
                        background-color: var(--vscode-dropdown-background);
                        color: var(--vscode-dropdown-foreground);
                        border: 1px solid var(--vscode-dropdown-border);
                        border-radius: 3px;
                        padding: 2px 4px;
                        font-size: 11px;
                        flex-grow: 1;
                        cursor: pointer;
                        max-width: 140px;
                    }
                    .refresh-btn {
                        background: transparent;
                        border: none;
                        color: var(--vscode-descriptionForeground);
                        cursor: pointer;
                        padding: 2px 6px;
                        font-size: 12px;
                        border-radius: 3px;
                    }
                    .refresh-btn:hover {
                        background-color: var(--vscode-toolbar-hoverBackground);
                    }

                    /* UNIFORM GRID LAYOUT */
                    .container {
                        display: grid;
                        grid-template-columns: 1fr 1fr;
                        gap: 10px;
                    }

                    /* BUTTON WRAPPER FOR HOVER DELETE */
                    .btn-wrapper {
                        display: flex;
                        flex-direction: column;
                        width: 100%;
                    }

                    .btn-row {
                        position: relative;
                        display: flex;
                        width: 100%;
                    }

                    .git-btn {
                        background-color: var(--vscode-editor-background);
                        color: var(--vscode-foreground);
                        border: 1px solid var(--vscode-panel-border);
                        padding: 8px 24px 8px 6px;
                        cursor: pointer;
                        border-radius: 4px;
                        font-size: 12px;
                        font-weight: 500;
                        text-align: center;
                        transition: background-color 0.2s ease, border-color 0.2s ease;
                        width: 100%;
                        box-sizing: border-box;
                        white-space: nowrap;
                        overflow: hidden;
                        text-overflow: ellipsis;
                    }
                    
                    .git-btn:hover {
                        background-color: var(--vscode-list-hoverBackground);
                        border-color: var(--vscode-focusBorder);
                    }

                    /* THE X BUTTON */
                    .delete-btn {
                        position: absolute;
                        right: 4px;
                        top: 50%;
                        transform: translateY(-50%);
                        background: transparent;
                        color: var(--vscode-descriptionForeground);
                        border: none;
                        width: 20px;
                        height: 20px;
                        cursor: pointer;
                        display: none;
                        align-items: center;
                        justify-content: center;
                        border-radius: 3px;
                        font-size: 16px;
                        line-height: 1;
                        padding-bottom: 2px;
                    }

                    .btn-row:hover .delete-btn {
                        display: flex;
                    }

                    .delete-btn:hover {
                        background-color: var(--vscode-toolbar-hoverBackground);
                        color: var(--vscode-errorForeground);
                    }
                    
                    /* SECTIONS AND DIVIDERS */
                    .divider {
                        margin: 16px 0;
                        height: 1px;
                        background-color: var(--vscode-panel-border);
                    }

                    .section-title {
                        font-size: 11px;
                        font-weight: bold;
                        text-transform: uppercase;
                        color: var(--vscode-descriptionForeground);
                        margin-bottom: 8px;
                        letter-spacing: 0.5px;
                    }

                    /* SAFETY NET (UNDO) PANEL */
                    .safety-grid {
                        display: grid;
                        grid-template-columns: 1fr 1fr;
                        gap: 10px;
                    }
                    .safety-btn {
                        background-color: var(--vscode-button-secondaryBackground);
                        color: var(--vscode-button-secondaryForeground);
                        border: 1px solid var(--vscode-panel-border);
                        padding: 8px 6px;
                        cursor: pointer;
                        border-radius: 4px;
                        font-size: 11px;
                        font-weight: 500;
                        text-align: center;
                        transition: background-color 0.2s ease;
                        width: 100%;
                        box-sizing: border-box;
                    }
                    .safety-btn:hover {
                        background-color: var(--vscode-button-secondaryHoverBackground);
                        border-color: var(--vscode-focusBorder);
                    }
                    .warning-btn {
                        border-color: var(--vscode-errorForeground);
                    }
                    .warning-btn:hover {
                        background-color: var(--vscode-statusBarItem-errorBackground, #c72e2e);
                        color: #ffffff;
                    }
                    
                    /* ADD CUSTOM BUTTON STYLING */
                    .add-btn {
                        background-color: var(--vscode-button-secondaryBackground);
                        color: var(--vscode-button-secondaryForeground);
                        border: 1px dashed var(--vscode-button-border, #888);
                        padding: 8px 10px;
                        cursor: pointer;
                        border-radius: 4px;
                        font-size: 12px;
                        font-weight: bold;
                        width: 100%;
                        transition: background-color 0.2s;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                        gap: 6px;
                    }
                    
                    .add-btn:hover {
                        background-color: var(--vscode-button-secondaryHoverBackground);
                        border: 1px solid var(--vscode-focusBorder);
                    }
                </style>
            </head>
            <body>
                <!-- Branch Management Panel -->
                <div class="branch-container">
                    <div class="branch-info">
                        <span class="branch-label">🌿 Branch:</span>
                        <select id="branch-select" class="branch-select">
                            <option value="">Checking...</option>
                        </select>
                    </div>
                    <button class="refresh-btn" id="refresh-branch-btn" title="Refresh Status">🔄</button>
                </div>

                <!-- Dynamic Grid Buttons -->
                <div class="container" id="buttons-container">
                    ${buttonsHtml}
                </div>

                <div class="divider"></div>

                <button class="add-btn" id="add-custom-btn">
                    ➕ Add Custom Button
                </button>
                
                <div class="divider"></div>

                <!-- Safety Net Section -->
                <div class="section-title">🛡️ Safety Net (Undo Actions)</div>
                <div class="safety-grid">
                    <div class="btn-wrapper">
                        <div class="btn-row">
                            <button class="safety-btn" id="unstage-btn">Unstage Files</button>
                        </div>
                    </div>
                    <div class="btn-wrapper">
                        <div class="btn-row">
                            <button class="safety-btn" id="undo-commit-btn">Undo Commit</button>
                        </div>
                    </div>
                </div>
                <div class="btn-wrapper" style="margin-top: 8px;">
                    <div class="btn-row">
                        <button class="safety-btn warning-btn" id="discard-changes-btn">Discard All Local Changes</button>
                    </div>
                </div>

                <script>
                    const vscode = acquireVsCodeApi();
                    
                    // Unified event handling
                    document.getElementById('buttons-container').addEventListener('click', (event) => {
                        const target = event.target;
                        if (target.classList.contains('git-btn')) {
                            const command = target.getAttribute('data-command');
                            vscode.postMessage({ type: 'runCommand', command: command });
                        } else if (target.classList.contains('delete-btn')) {
                            const index = parseInt(target.getAttribute('data-index'), 10);
                            vscode.postMessage({ type: 'deleteCustomButton', index: index });
                        }
                    });

                    document.getElementById('add-custom-btn').addEventListener('click', () => {
                        vscode.postMessage({ type: 'addCustomButton' });
                    });

                    document.getElementById('branch-select').addEventListener('change', (event) => {
                        const branch = event.target.value;
                        if (branch) {
                            vscode.postMessage({ type: 'switchBranch', branch: branch });
                        }
                    });

                    document.getElementById('refresh-branch-btn').addEventListener('click', () => {
                        vscode.postMessage({ type: 'getBranchData' });
                    });

                    document.getElementById('unstage-btn').addEventListener('click', () => {
                        vscode.postMessage({ type: 'unstageFiles' });
                    });

                    document.getElementById('undo-commit-btn').addEventListener('click', () => {
                        vscode.postMessage({ type: 'undoCommit' });
                    });

                    document.getElementById('discard-changes-btn').addEventListener('click', () => {
                        vscode.postMessage({ type: 'discardChanges' });
                    });

                    // Handle incoming messages from Extension logic
                    window.addEventListener('message', event => {
                        const message = event.data;
                        if (message.type === 'branchData') {
                            const select = document.getElementById('branch-select');
                            select.innerHTML = '';
                            
                            if (!message.current && message.list.length === 0) {
                                const opt = document.createElement('option');
                                opt.value = '';
                                opt.text = 'No Repo Detected';
                                select.appendChild(opt);
                                return;
                            }

                            message.list.forEach(branch => {
                                const opt = document.createElement('option');
                                opt.value = branch;
                                opt.text = branch;
                                if (branch === message.current) {
                                    opt.selected = true;
                                }
                                select.appendChild(opt);
                            });
                        }
                    });

                    // Handshake: Request branch details as soon as DOM is fully ready
                    document.addEventListener('DOMContentLoaded', () => {
                        vscode.postMessage({ type: 'getBranchData' });
                    });
                </script>
            </body>
            </html>
        `;
    }

    runGitCommand(command) {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) {
            vscode.window.showErrorMessage("No workspace open to run Git commands.");
            return;
        }

        const terminalName = 'Git Commands';
        let terminal = vscode.window.terminals.find(t => t.name === terminalName);
        if (!terminal) {
            terminal = vscode.window.createTerminal(terminalName);
        }
        terminal.show();
        terminal.sendText(command);
    }
}

module.exports = {
    activate
};