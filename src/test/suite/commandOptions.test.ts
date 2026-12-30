import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');
import { OpenAIApi } from 'openai';

import Command from '../../core/command';
import Fn from '../../core/fn';
import { setOpenAIApiKey, setOpenAIModel } from '../../core/openai-client';
import Variable from '../../core/variable';

function ensureVscodeMock(): () => void {
	try {
		require.resolve('vscode');
		return () => {};
	} catch {
		const originalLoad = (Module as any)._load;
		const vscodeMock = {
			workspace: {
				workspaceFolders: undefined,
				openTextDocument: async (filePath: string) => ({
					getText: () => fs.readFileSync(filePath, 'utf8')
				})
			}
		};

		(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
			if (request === 'vscode') {
				return vscodeMock;
			}
			return originalLoad.apply(this, [request, parent, isMain]);
		};

		return () => {
			(Module as any)._load = originalLoad;
		};
	}
}

suite('Per-command model and temperature options', () => {
	let restoreVscode: () => void;
	let commandRunnerContextCtor: any;
	let getCommandRunnerContextFn: any;
	let importSnippetsFn: any;
	let importSnippetObjectFn: any;

	let originalCreateChatCompletion: typeof OpenAIApi.prototype.createChatCompletion;
	let originalCreateCompletion: typeof OpenAIApi.prototype.createCompletion;
	let chatCalls: any[];
	let completionCalls: any[];

	suiteSetup(() => {
		restoreVscode = ensureVscodeMock();
		const runnerModule = require('../../core/command-runner-context');
		commandRunnerContextCtor = runnerModule.CommandRunnerContext;
		getCommandRunnerContextFn = runnerModule.default;
		const importModule = require('../../core/importSnippets');
		importSnippetsFn = importModule.default;
		importSnippetObjectFn = importModule.importSnippetObject;
	});

	suiteTeardown(() => {
		restoreVscode();
	});

	setup(() => {
		chatCalls = [];
		completionCalls = [];
		originalCreateChatCompletion = OpenAIApi.prototype.createChatCompletion;
		originalCreateCompletion = OpenAIApi.prototype.createCompletion;

		OpenAIApi.prototype.createChatCompletion = (async (request: any) => {
			chatCalls.push(request);
			return {
				data: {
					choices: [{ message: { content: 'mock-gpt-response' } }]
				}
			} as any;
		}) as any;

		OpenAIApi.prototype.createCompletion = (async (request: any) => {
			completionCalls.push(request);
			return {
				data: {
					choices: [{ text: 'mock-davinci-response' }]
				}
			} as any;
		}) as any;

		setOpenAIApiKey('test-key');
		setOpenAIModel('gpt-3.5-turbo');
	});

	teardown(() => {
		OpenAIApi.prototype.createChatCompletion = originalCreateChatCompletion;
		OpenAIApi.prototype.createCompletion = originalCreateCompletion;
	});

	test('Command stores optional model and temperature including 0', () => {
		const cmdWithOverrides = new Command('quality', 'Review {system.selection}', 'replace', 'High quality review', {
			model: 'gpt-4',
			temperature: 0
		});
		assert.strictEqual(cmdWithOverrides.model, 'gpt-4');
		assert.strictEqual(cmdWithOverrides.temperature, 0);

		const cmdDefault = new Command('default', 'Explain {system.selection}', 'replace');
		assert.strictEqual(cmdDefault.model, undefined);
		assert.strictEqual(cmdDefault.temperature, undefined);
	});

	test('runCommand passes command-level model and temperature to OpenAI and falls back to defaults', async () => {
		const ctx = new commandRunnerContextCtor();
		const capturedAnswers: string[] = [];
		ctx.setFunction(new Fn('capture', ({ system }: any) => {
			capturedAnswers.push(system.answer);
		}));
		ctx.setSystemVariable(new Variable('selection', 'const x = 1;'));

		const customCmd = new Command('custom', 'Refactor: {system.selection}', 'capture', undefined, {
			model: 'gpt-4',
			temperature: 0
		});
		await ctx.runCommand(customCmd);

		assert.strictEqual(chatCalls.length, 1);
		assert.strictEqual(chatCalls[0].model, 'gpt-4');
		assert.strictEqual(chatCalls[0].temperature, 0);
		assert.strictEqual(capturedAnswers[0], 'mock-gpt-response\n');

		const fallbackCmd = new Command('fallback', 'Explain: {system.selection}', 'capture');
		await ctx.runCommand(fallbackCmd);

		assert.strictEqual(chatCalls.length, 2);
		assert.strictEqual(chatCalls[1].model, 'gpt-3.5-turbo');
		assert.strictEqual(chatCalls[1].temperature, 0.7);
	});

	test('runCommand handles partial, whitespace/empty, and invalid overrides safely', async () => {
		const ctx = new commandRunnerContextCtor();
		ctx.setFunction(new Fn('noop', () => {}));

		const tempOnlyCmd = new Command('tempOnly', 'Hi', 'noop', undefined, {
			temperature: 0.2
		});
		await ctx.runCommand(tempOnlyCmd);
		assert.strictEqual(chatCalls[0].model, 'gpt-3.5-turbo');
		assert.strictEqual(chatCalls[0].temperature, 0.2);

		const blankAndInvalidCmd = new Command('blankAndInvalid', 'Hi', 'noop', undefined, {
			model: '   ',
			temperature: '' as any
		});
		await ctx.runCommand(blankAndInvalidCmd);
		assert.strictEqual(chatCalls[1].model, 'gpt-3.5-turbo');
		assert.strictEqual(chatCalls[1].temperature, 0.7);

		const davinciCmd = new Command('davinciCmd', 'Complete', 'noop', undefined, {
			model: 'text-davinci-003',
			temperature: 0.4
		});
		await ctx.runCommand(davinciCmd);
		assert.strictEqual(completionCalls.length, 1);
		assert.strictEqual(completionCalls[0].model, 'text-davinci-003');
		assert.strictEqual(completionCalls[0].temperature, 0.4);

		setOpenAIModel('text-davinci-003');
		const gptOverrideCmd = new Command('gptOverride', 'Chat', 'noop', undefined, {
			model: ' gpt-4 '
		});
		await ctx.runCommand(gptOverrideCmd);
		assert.strictEqual(chatCalls.length, 3);
		assert.strictEqual(chatCalls[2].model, 'gpt-4');
		assert.strictEqual(chatCalls[2].temperature, 0.7);
	});

	test('importSnippetObject and importSnippets preserve model and temperature across YAML, JSON, and JS', async () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openai-snippets-test-'));

		try {
			const runnerCtx = getCommandRunnerContextFn();

			importSnippetObjectFn({
				commands: [
					{
						name: 'arrayCmd',
						prompt: 'Prompt A',
						handler: 'replace',
						model: 'gpt-4',
						temperature: 0.1
					}
				]
			});

			const yamlFile = path.join(tmpDir, 'snippets.yaml');
			fs.writeFileSync(yamlFile, [
				'commands:',
				'  yamlCmd:',
				'    name: yamlCmd',
				'    prompt: Prompt YAML',
				'    model: gpt-4',
				'    temperature: 0',
				'    handler: replace'
			].join('\n'));

			const jsonFile = path.join(tmpDir, 'snippets.json');
			fs.writeFileSync(jsonFile, JSON.stringify({
				commands: {
					jsonCmd: {
						name: 'jsonCmd',
						prompt: 'Prompt JSON',
						model: 'anthropic/claude-sonnet-4.5',
						temperature: 0.3,
						handler: 'replace'
					}
				}
			}));

			const jsFile = path.join(tmpDir, 'snippets.js');
			fs.writeFileSync(jsFile, `module.exports = {
				commands: [
					{
						name: 'jsCmd',
						template: 'Prompt JS',
						model: 'gpt-3.5-turbo',
						temperature: 0.9,
						handler: 'replace'
					}
				]
			};`);

			await importSnippetsFn(`${yamlFile};${jsonFile};${jsFile}`);

			const byName = new Map<string, Command>(
				runnerCtx.getCommands().map((c: Command) => [c.name, c])
			);

			assert.strictEqual(byName.get('arrayCmd')?.model, 'gpt-4');
			assert.strictEqual(byName.get('arrayCmd')?.temperature, 0.1);

			assert.strictEqual(byName.get('yamlCmd')?.model, 'gpt-4');
			assert.strictEqual(byName.get('yamlCmd')?.temperature, 0);

			assert.strictEqual(byName.get('jsonCmd')?.model, 'anthropic/claude-sonnet-4.5');
			assert.strictEqual(byName.get('jsonCmd')?.temperature, 0.3);

			assert.strictEqual(byName.get('jsCmd')?.model, 'gpt-3.5-turbo');
			assert.strictEqual(byName.get('jsCmd')?.temperature, 0.9);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
