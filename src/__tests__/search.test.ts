import {
    detectDirectOpen,
    createFuse,
    createIndex,
    searchIndex,
    fuseSearch,
    frequentCommands,
    usageBoost,
} from '../search';
import { DIRECT_OPEN_ID } from '../constants';
import { Command } from '../types';

describe('detectDirectOpen', () => {
    it('returns null for empty string', () => expect(detectDirectOpen('')).toBeNull());
    it('returns null for whitespace only', () => expect(detectDirectOpen('   ')).toBeNull());
    it('returns null for plain keyword', () => expect(detectDirectOpen('google')).toBeNull());
    it('returns null for bare domain', () => expect(detectDirectOpen('google.com')).toBeNull());

    it('detects https URL', () => {
        const result = detectDirectOpen('https://example.com');
        expect(result).not.toBeNull();
        expect(result!.id).toBe(DIRECT_OPEN_ID);
        expect(result!.category).toBe('url');
    });

    it('detects http URL', () => {
        expect(detectDirectOpen('http://example.com')?.category).toBe('url');
    });

    it('detects ftp URL', () => {
        expect(detectDirectOpen('ftp://files.example.com')?.category).toBe('url');
    });

    it('detects mailto: as url category', () => {
        expect(detectDirectOpen('mailto:someone@example.com')?.category).toBe('url');
    });

    // open_target refuses every scheme outside http, https, ftp and mailto
    it.each(['file:///C:/foo', 'scoot://reload', 'javascript:alert(1)', 'data:text/html,x'])(
        'does not offer to open %s',
        (query) => expect(detectDirectOpen(query)).toBeNull(),
    );

    it('detects Windows absolute path', () => {
        const result = detectDirectOpen('C:\\Users\\foo\\bar.txt');
        expect(result!.category).toBe('file');
    });

    it('detects UNC path', () => {
        expect(detectDirectOpen('\\\\server\\share')?.category).toBe('file');
    });

    it('detects Unix absolute path', () => {
        expect(detectDirectOpen('/usr/bin/bash')?.category).toBe('file');
    });

    it('detects a path that starts with an environment variable', () => {
        expect(detectDirectOpen('%LOCALAPPDATA%\\Programs')?.category).toBe('file');
        expect(detectDirectOpen('%ProgramFiles(x86)%/app')?.category).toBe('file');
        // 変数名になれない入力や、変数の直後に文字が続く入力は開かない
        expect(detectDirectOpen('%20%\\x')).toBeNull();
        expect(detectDirectOpen('%LOCALAPPDATA%')?.category).toBe('file');
        expect(detectDirectOpen('%LOCALAPPDATA%x')).toBeNull();
        expect(detectDirectOpen('100%\\done')).toBeNull();
    });

    it('detects home-relative path', () => {
        expect(detectDirectOpen('~/documents')?.category).toBe('file');
        expect(detectDirectOpen('~\\documents')?.category).toBe('file');
        expect(detectDirectOpen('~name')).toBeNull();
    });

    it('trims whitespace before matching', () => {
        expect(detectDirectOpen('  https://example.com  ')?.category).toBe('url');
    });

    it('sets command to trimmed query', () => {
        const result = detectDirectOpen('  https://example.com  ');
        expect(result!.command).toBe('https://example.com');
    });
});

// Run history is keyed by `command`, so each test command gets its own (the name)
const makeCommand = (name: string, id = name): Command => ({
    id,
    name,
    category: 'url',
    source: 'user',
    command: name,
    description: '',
});

describe('fuseSearch', () => {
    const commands = [
        makeCommand('GitHub'),
        makeCommand('Google'),
        makeCommand('Gmail'),
        makeCommand('Visual Studio Code'),
    ];
    const fuse = createFuse(commands, 0.4);

    it('returns all commands (up to maxResults) for empty query', () => {
        const results = fuseSearch(fuse, '', commands, 10);
        expect(results).toHaveLength(4);
        expect(results[0].score).toBe(0);
    });

    it('respects maxResults for empty query', () => {
        const results = fuseSearch(fuse, '', commands, 2);
        expect(results).toHaveLength(2);
    });

    it('returns matching results for a query', () => {
        const results = fuseSearch(fuse, 'git', commands, 10);
        expect(results.some((r) => r.command.name === 'GitHub')).toBe(true);
    });

    it('returns empty array for query with no matches', () => {
        const results = fuseSearch(fuse, 'xyzzy', commands, 10);
        expect(results).toHaveLength(0);
    });

    it('trims whitespace-only query and returns all commands', () => {
        const results = fuseSearch(fuse, '   ', commands, 10);
        expect(results).toHaveLength(4);
    });
});

describe('fuseSearch highlights', () => {
    const cmd = (name: string): Command => ({
        id: name,
        name,
        category: 'url',
        source: 'user',
        command: 'https://example.com',
        description: '',
    });

    it('keeps scattered one-letter hits so every result shows why it matched', () => {
        const commands = [cmd('Discord Inc')];
        const fuse = createFuse(commands, 0.6);
        const [hit] = fuseSearch(fuse, 'dc', commands, 10);
        const runs = hit.matches.flatMap((m) => m.indices);
        expect(runs.length).toBeGreaterThan(0);
    });

    it('still highlights when the query itself is one letter', () => {
        const commands = [cmd('GitHub')];
        const fuse = createFuse(commands, 0.5);
        const [hit] = fuseSearch(fuse, 'g', commands, 10);
        expect(hit.matches.flatMap((m) => m.indices).length).toBeGreaterThan(0);
    });
});

describe('run history', () => {
    const NOW = Date.UTC(2026, 9, 18);
    const DAY = 24 * 60 * 60 * 1000;
    const commands = [makeCommand('Docs A'), makeCommand('Docs B'), makeCommand('Zebra')];
    const fuse = createFuse(commands, 0.6);
    const names = (usage: Record<string, { count: number; lastUsed: number }>) =>
        fuseSearch(fuse, 'docs', commands, 10, usage, NOW).map((r) => r.command.name);

    it('keeps the match order when nothing was run', () => {
        expect(names({})).toEqual(['Docs A', 'Docs B']);
    });

    it('keeps the list order for an empty query, as a folder alias lists its contents', () => {
        const usage = { Zebra: { count: 5, lastUsed: NOW } };
        const listed = fuseSearch(fuse, '', commands, 10, usage, NOW);
        expect(listed.map((r) => r.command.name)).toEqual(['Docs A', 'Docs B', 'Zebra']);
    });

    it('puts the command run more often first among equal matches', () => {
        expect(names({ 'Docs B': { count: 5, lastUsed: NOW } })[0]).toBe('Docs B');
    });

    it('lets a recent run outweigh an old one', () => {
        const usage = {
            'Docs A': { count: 5, lastUsed: NOW - 365 * DAY },
            'Docs B': { count: 2, lastUsed: NOW },
        };
        expect(names(usage)[0]).toBe('Docs B');
    });

    it('never lifts a poor match over a clearly better one', () => {
        const list = [makeCommand('Terminal'), makeCommand('Term sheet notes archive')];
        const f = createFuse(list, 0.6);
        const usage = { 'Term sheet notes archive': { count: 1000, lastUsed: NOW } };
        const [first] = fuseSearch(f, 'terminal', list, 10, usage, NOW);
        expect(first.command.name).toBe('Terminal');
    });

    it('halves a run’s weight every 30 days', () => {
        const now = usageBoost({ count: 1, lastUsed: NOW }, NOW);
        expect(usageBoost({ count: 2, lastUsed: NOW - 30 * DAY }, NOW)).toBeCloseTo(now, 10);
        expect(usageBoost({ count: 4, lastUsed: NOW - 60 * DAY }, NOW)).toBeCloseTo(now, 10);
    });

    it('caps the boost', () => {
        expect(usageBoost({ count: 1e6, lastUsed: NOW }, NOW)).toBeLessThanOrEqual(0.05);
        expect(usageBoost(undefined, NOW)).toBe(0);
    });
});

describe('local path penalty', () => {
    const NOW = Date.UTC(2026, 9, 18);
    // Own id: results are keyed by id, so a same-named Command would replace the local entry
    const local = (name: string): Command => ({
        ...makeCommand(name, `local-${name}`),
        source: 'local',
    });
    const first = (
        commands: Command[],
        query: string,
        usage: Record<string, { count: number; lastUsed: number }> = {},
    ) => fuseSearch(createFuse(commands, 0.6), query, commands, 10, usage, NOW)[0].command;

    it('puts a Command above a local entry with the same match', () => {
        expect(first([local('Docs'), makeCommand('Docs')], 'docs').source).toBe('user');
    });

    it('still lets a clearly better local match win', () => {
        const commands = [makeCommand('Term sheet notes archive'), local('Terminal')];
        expect(first(commands, 'terminal').source).toBe('local');
    });

    it('does not change the order of non-local entries', () => {
        const commands = [makeCommand('Docs A'), { ...makeCommand('Docs B'), source: 'bookmark' }];
        expect(first(commands, 'docs').name).toBe('Docs A');
    });

    it('still applies run history to local entries', () => {
        const commands = [local('Docs A'), local('Docs B')];
        const usage = { 'Docs B': { count: 5, lastUsed: NOW } };
        expect(first(commands, 'docs', usage).name).toBe('Docs B');
    });
});

describe('frequentCommands', () => {
    const NOW = Date.UTC(2026, 9, 18);
    const DAY = 24 * 60 * 60 * 1000;
    const commands = [makeCommand('A'), makeCommand('B'), makeCommand('C'), makeCommand('D')];
    const names = (usage: Record<string, { count: number; lastUsed: number }>, max = 10) =>
        frequentCommands(commands, usage, max, NOW).map((r) => r.command.name);

    it('lists nothing when no command has been run', () => {
        expect(names({})).toEqual([]);
    });

    it('lists only commands that were run, most used first', () => {
        const usage = {
            A: { count: 1, lastUsed: NOW },
            C: { count: 9, lastUsed: NOW },
        };
        expect(names(usage)).toEqual(['C', 'A']);
    });

    it('ranks a recent run above an old one', () => {
        const usage = {
            A: { count: 5, lastUsed: NOW - 365 * DAY },
            B: { count: 2, lastUsed: NOW },
        };
        expect(names(usage)).toEqual(['B', 'A']);
    });

    it('ignores history of commands that no longer exist and respects maxResults', () => {
        const usage = {
            gone: { count: 99, lastUsed: NOW },
            A: { count: 3, lastUsed: NOW },
            B: { count: 2, lastUsed: NOW },
        };
        expect(names(usage, 1)).toEqual(['A']);
    });
});

describe('abbreviations', () => {
    const names = [
        'Comet',
        'Node.js',
        'Visual Studio Code',
        'RecoveryDrive',
        'oni0002/vscode-todomd',
    ];
    const commands = names.map((n) => makeCommand(n));
    const fuse = createFuse(commands, 0.5);

    it('ranks word-start abbreviations above scattered Fuse hits', () => {
        const results = fuseSearch(fuse, 'vscode', commands, 10);
        const order = results.map((r) => r.command.name);
        expect(order.indexOf('Visual Studio Code')).toBeLessThan(order.indexOf('Comet'));
        expect(order.indexOf('Visual Studio Code')).toBeLessThan(order.indexOf('RecoveryDrive'));
    });

    it('finds a command Fuse alone would drop at a strict threshold', () => {
        const strict = createFuse(commands, 0.3);
        const results = fuseSearch(strict, 'vscode', commands, 10);
        expect(results.map((r) => r.command.name)).toContain('Visual Studio Code');
    });

    it('highlights the matched word starts', () => {
        const [hit] = fuseSearch(fuse, 'vscode', [commands[2]], 10);
        expect(hit.matches[0]).toEqual({
            key: 'name',
            indices: [
                [0, 0],
                [7, 7],
                [14, 17],
            ],
        });
    });

    it('does not duplicate a command that both match', () => {
        const results = fuseSearch(fuse, 'vscode', commands, 10);
        const ids = results.map((r) => r.command.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('searchIndex', () => {
    it('searches the list it was built from, as fuseSearch does with that pair', () => {
        const commands = [makeCommand('GitHub'), makeCommand('Google'), makeCommand('Gmail')];
        const index = createIndex(commands, 0.4);
        expect(searchIndex(index, 'git', 10).map((r) => r.command.name)).toEqual(
            fuseSearch(index.fuse, 'git', commands, 10).map((r) => r.command.name),
        );
        expect(searchIndex(index, '', 2)).toHaveLength(2);
    });
});
