const vscode = require('vscode');
const { exec } = require('child_process');

function activate(context) {
    // --- Premium AI-Style Status Bar Button ---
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

    // 1. Register Webviews
    const githubProvider = new GithubWebviewProvider();
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('github-webview', githubProvider)
    );

    const gitCommandsProvider = new GitCommandsWebviewProvider();
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('git-buttons-webview', gitCommandsProvider)
    );
    
    // Listen to settings changes to auto-refresh buttons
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
                        transition: 0.2s;
                    }
                    button:hover { background-color: var(--vscode-button-hoverBackground); }
                    .url { color: var(--vscode-textLink-foreground); font-size: 12px; word-wrap: break-word; }
                </style>
            </head>
            <body>
                <div>
                    <span style="font-size: 12px; color: var(--vscode-descriptionForeground);">Detected Repository:</span><br>
                    <span class="url">${url}</span>
                </div>
                
                <button onclick="openGitHub()">Open GitHub inside VS Code</button>

                <script>
                    const vscode = acquireVsCodeApi();
                    function openGitHub() {
                        vscode.postMessage({ type: 'openInBrowser', url: '${url}' });
                    }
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
                if (url.startsWith('git@github.com:')) url = url.replace('git@github.com:', 'https://github.com/');
                if (url.endsWith('.git')) url = url.slice(0, -4);
                resolve(url);
            });
        });
    }
}

// --- GIT COMMAND BUTTONS WEBVIEW ---
class GitCommandsWebviewProvider {
    constructor() {
        this._view = undefined;
        // Mapping of standard commands to educational descriptions
        this._descriptions = {
            'git init': 'Initializes a new, empty Git repository in this workspace folder.',
            'git add .': 'Stages all changed and new files, preparing them for your next commit.',
            'git status': 'Shows current directory changes (tracked, unstaged, and new files).',
            'git push': 'Sends your local commits to the remote branch on GitHub.',
            'git push origin main': 'Sends your local commits specifically to the main branch on GitHub.',
            'git pull': 'Downloads changes from GitHub and merges them directly into your workspace.',
            'git fetch': 'Checks GitHub for changes without altering any of your local files.',
            'git checkout -b {input}': 'Creates a brand-new branch using your input name and switches to it.',
            'git log --oneline': 'Shows your commit history formatted into clear, single-line summaries.'
        };
    }

    resolveWebviewView(webviewView) {
        this._view = webviewView;
        webviewView.webview.options = { enableScripts: true };

        this.updateHtml();

        webviewView.webview.onDidReceiveMessage(async message => {
            if (message.type === 'runCommand') {
                let cmd = message.command;
                if (cmd.includes('{input}')) {
                    const userInput = await vscode.window.showInputBox({
                        prompt: 'Enter value',
                        placeHolder: 'e.g. feature-branch-name'
                    });
                    if (!userInput) return; 
                    cmd = cmd.replace('{input}', userInput);
                }
                this.runGitCommand(cmd);
                setTimeout(() => this.sendBranchData(), 1500);
            } 
            else if (message.type === 'addCustomButton') {
                this.promptForNewButton();
            }
            else if (message.type === 'deleteCustomButton') {
                this.deleteCustomButton(message.index);
            }
            else if (message.type === 'getBranchData') {
                this.sendBranchData();
            }
            else if (message.type === 'switchBranch') {
                this.runGitCommand(`git checkout ${message.branch}`);
                setTimeout(() => this.sendBranchData(), 1500);
            }
            else if (message.type === 'unstageFiles') {
                this.runGitCommand('git reset HEAD');
            }
            else if (message.type === 'undoCommit') {
                const confirm = await vscode.window.showWarningMessage(
                    'Are you sure you want to undo your last local commit? Your code changes will safely remain in your editor.',
                    { modal: true },
                    'Yes, Undo Commit'
                );
                if (confirm === 'Yes, Undo Commit') {
                    this.runGitCommand('git reset --soft HEAD~1');
                }
            }
            else if (message.type === 'discardChanges') {
                const confirm = await vscode.window.showWarningMessage(
                    'Warning: This will permanently delete all uncommitted changes in your working directory. This action cannot be undone. Do you want to proceed?',
                    { modal: true },
                    'Discard All Changes'
                );
                if (confirm === 'Discard All Changes') {
                    this.runGitCommand('git restore .');
                }
            }
        });

        // Trigger loading branch information on initial load
        this.sendBranchData();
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
            exec('git branch --show-current', { cwd }, (err, stdout) => {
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
                placeHolder: 'e.g. Commit All'
            });
            if (!label || label.trim() === '') return;

            const command = await vscode.window.showInputBox({
                title: 'Step 2 of 2: Terminal Command',
                prompt: `What git command should the "${label}" button run?`,
                placeHolder: 'e.g. git commit -am "update"'
            });
            if (!command || command.trim() === '') return;

            const config = vscode.workspace.getConfiguration('githubSidebar');
            const currentCommands = config.get('customCommands') || [];
            
            const updatedCommands = [...currentCommands, { 
                label: label.trim(), 
                command: command.trim() 
            }];
            
            await config.update('customCommands', updatedCommands, true);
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
            await config.update('customCommands', updatedCommands, true);
        }
    }

    updateHtml() {
        if (!this._view) return;

        const config = vscode.workspace.getConfiguration('githubSidebar');
        const commands = config.get('customCommands') || [];

        // Dynamic command rendering with conditional explanations
        const buttonsHtml = commands.map((cmd, index) => {
            const normalizedCmd = cmd.command.trim();
            const explanationText = this._descriptions[normalizedCmd] || `Runs custom command: "${cmd.command}"`;
            return `
                <div class="btn-wrapper">
                    <button class="git-btn" title="${cmd.command}" onclick="runCommand('${cmd.command.replace(/'/g, "\\'")}')">
                        ${cmd.label}
                    </button>
                    <button class="delete-btn" title="Remove ${cmd.label}" onclick="deleteCommand(${index})">
                        &times;
                    </button>
                    <div class="explanation">${explanationText}</div>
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
                        margin-bottom: 12px;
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

                    /* CHEAT SHEET TOGGLE */
                    .toggle-container {
                        margin-bottom: 16px;
                    }
                    .toggle-label {
                        display: flex;
                        align-items: center;
                        gap: 6px;
                        font-size: 11px;
                        cursor: pointer;
                        color: var(--vscode-descriptionForeground);
                        user-select: none;
                    }

                    /* UNIFORM GRID LAYOUT */
                    .container {
                        display: grid;
                        grid-template-columns: 1fr 1fr;
                        gap: 10px;
                    }

                    /* BUTTON WRAPPER FOR HOVER DELETE */
                    .btn-wrapper {
                        position: relative;
                        display: flex;
                        flex-direction: column;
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

                    /* EXPLANATIONS (CHEAT SHEET MODE) */
                    .explanation {
                        display: none;
                        font-size: 10px;
                        color: var(--vscode-descriptionForeground);
                        margin-top: 4px;
                        white-space: normal;
                        text-align: left;
                        padding: 4px;
                        background-color: var(--vscode-editor-inactiveSelectionBackground);
                        border-left: 2px solid var(--vscode-focusBorder);
                        border-radius: 2px;
                        box-sizing: border-box;
                    }
                    .explain-active .explanation {
                        display: block;
                    }

                    /* THE X BUTTON */
                    .delete-btn {
                        position: absolute;
                        right: 4px;
                        top: 15px;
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

                    .btn-wrapper:hover .delete-btn {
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
                        transition: 0.2s ease;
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
                        transition: 0.2s;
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
                <!-- 🌿 Branch Management panel -->
                <div class="branch-container">
                    <div class="branch-info">
                        <span class="branch-label">🌿 Branch:</span>
                        <select id="branch-select" class="branch-select" onchange="switchBranch(this.value)">
                            <option value="">Checking...</option>
                        </select>
                    </div>
                    <button class="refresh-btn" onclick="refreshBranch()" title="Refresh Status">🔄</button>
                </div>

                <!-- 📖 Educational Explanations toggle -->
                <div class="toggle-container">
                    <label class="toggle-label">
                        <input type="checkbox" id="explain-toggle" onclick="toggleExplanations()"> Explain Commands
                    </label>
                </div>

                <!-- Dynamic Grid Buttons -->
                <div class="container">
                    ${buttonsHtml}
                </div>

                <div class="divider"></div>

                <button class="add-btn" onclick="addCustomButton()">
                    ➕ Add Custom Button
                </button>
                
                <div class="divider"></div>

                <!-- 🛡️ Safety Net / Undo Section -->
                <div class="section-title">🛡️ Safety Net (Undo Actions)</div>
                <div class="safety-grid">
                    <div class="btn-wrapper">
                        <button class="safety-btn" onclick="unstageFiles()">Unstage Files</button>
                        <div class="explanation">Removes staged edits from the commit list safely.</div>
                    </div>
                    <div class="btn-wrapper">
                        <button class="safety-btn" onclick="undoCommit()">Undo Commit</button>
                        <div class="explanation">Unravels your last commit, keeping your code edits intact.</div>
                    </div>
                </div>
                <div class="btn-wrapper" style="margin-top: 8px;">
                    <button class="safety-btn warning-btn" onclick="discardChanges()">Discard All Local Changes</button>
                    <div class="explanation">Reverts all modified code to the latest commit. Warning: This cannot be undone!</div>
                </div>

                <script>
                    const vscode = acquireVsCodeApi();
                    
                    function runCommand(command) {
                        vscode.postMessage({ type: 'runCommand', command: command });
                    }

                    function addCustomButton() {
                        vscode.postMessage({ type: 'addCustomButton' });
                    }

                    function deleteCommand(index) {
                        vscode.postMessage({ type: 'deleteCustomButton', index: index });
                    }

                    function switchBranch(branch) {
                        if (branch) {
                            vscode.postMessage({ type: 'switchBranch', branch: branch });
                        }
                    }

                    function refreshBranch() {
                        vscode.postMessage({ type: 'getBranchData' });
                    }

                    function unstageFiles() {
                        vscode.postMessage({ type: 'unstageFiles' });
                    }

                    function undoCommit() {
                        vscode.postMessage({ type: 'undoCommit' });
                    }

                    function discardChanges() {
                        vscode.postMessage({ type: 'discardChanges' });
                    }

                    function toggleExplanations() {
                        const isChecked = document.getElementById('explain-toggle').checked;
                        if (isChecked) {
                            document.body.classList.add('explain-active');
                        } else {
                            document.body.classList.remove('explain-active');
                        }
                        vscode.setState({ explainActive: isChecked });
                    }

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

                    // Restore state session on focus reload
                    const previousState = vscode.getState();
                    if (previousState && previousState.explainActive) {
                        document.getElementById('explain-toggle').checked = true;
                        document.body.classList.add('explain-active');
                    }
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