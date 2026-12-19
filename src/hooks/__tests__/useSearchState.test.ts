import { renderHook, act } from '@testing-library/react';
import { useSearchState } from '../useSearchState';
import { Command } from '../../types';

// A command with an alias takes arguments unless the test says otherwise. Run history is keyed
// by `command`, so each command without arguments gets its own.
const makeCmd = (
    name: string,
    id = name,
    alias?: string,
    command = alias ? 'https://example.com/?q={$1}' : id,
): Command => ({
    id,
    name,
    category: 'url',
    source: 'user',
    command,
    description: '',
    alias,
});

const THRESHOLD = 0.4;
const MAX = 10;

describe('useSearchState', () => {
    describe('initial state', () => {
        it('starts in idle mode with empty query', () => {
            const { result } = renderHook(() => useSearchState([], THRESHOLD, MAX));
            expect(result.current.query).toBe('');
            expect(result.current.searchMode.mode).toBe('idle');
        });
    });

    describe('search mode', () => {
        const commands = [makeCmd('GitHub'), makeCmd('Google'), makeCmd('Gmail')];

        it('transitions to search mode on query input', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('git');
            });
            expect(result.current.searchMode.mode).toBe('search');
            expect(result.current.results.length).toBeGreaterThan(0);
        });

        it('returns to idle when query is cleared', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('git');
            });
            act(() => {
                result.current.handleQueryChange('');
            });
            expect(result.current.searchMode.mode).toBe('idle');
        });

        it('selectedIndex starts at 0', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('g');
            });
            expect(result.current.selectedIndex).toBe(0);
        });
    });

    describe('an alias on a command without placeholders', () => {
        // Declared once: a fresh array on every render would re-run the hook's effect forever
        const commands = [makeCmd('Visual Studio Code', 'vscode', 'code', 'C:\\Apps\\Code.lnk')];

        it('is only another name to search by, never argument mode', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('code ');
            });
            expect(result.current.searchMode.mode).toBe('search');
            expect(result.current.results[0]?.command.id).toBe('vscode');
        });
    });

    describe('a folder alias (Local Path)', () => {
        const local = (name: string, scopes: string[]): Command => ({
            ...makeCmd(name),
            source: 'local',
            category: 'file',
            scopes,
        });
        const commands = [
            local('report.md', ['pj']),
            local('report-draft.md', ['pj']),
            local('report.pdf', ['doc']),
            makeCmd('Report Tool'),
        ];
        const type = (query: string) => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange(query);
            });
            return result.current.results.map((r) => r.command.name).sort();
        };

        it('searches only that folder after the alias and a space', () => {
            expect(type('pj report')).toEqual(['report-draft.md', 'report.md']);
            expect(type('doc report')).toEqual(['report.pdf']);
        });

        it('lists the folder before a keyword is typed', () => {
            expect(type('pj ')).toEqual(['report-draft.md', 'report.md']);
        });

        it('stays a normal search while the alias itself is still being typed', () => {
            expect(type('pj')).not.toContain('report-draft.md');
        });

        it('shows only a few local files in the normal search but all of them under the folder', () => {
            const many = [
                ...Array.from({ length: 6 }, (_, i) => local(`notes${i}.md`, ['pj'])),
                makeCmd('Notes App'),
            ];
            const names = (query: string) => {
                const { result } = renderHook(() => useSearchState(many, THRESHOLD, 20));
                act(() => {
                    result.current.handleQueryChange(query);
                });
                return result.current.results.map((r) => r.command.name);
            };
            expect(names('notes').filter((n) => n.endsWith('.md'))).toHaveLength(3);
            expect(names('notes').includes('Notes App')).toBe(true);
            expect(names('pj notes')).toHaveLength(6);
        });

        it('is flagged as scoped only while searching under the folder', () => {
            const scoped = (query: string) => {
                const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
                act(() => {
                    result.current.handleQueryChange(query);
                });
                return result.current.scoped;
            };
            expect(scoped('pj ')).toBe(true);
            expect(scoped('pj report')).toBe(true);
            expect(scoped('pj')).toBe(false);
            expect(scoped('report')).toBe(false);
        });

        it('gives way to an alias that takes arguments', () => {
            const clash = [...commands, makeCmd('Open PJ', 'pj-cmd', 'pj')];
            const { result } = renderHook(() => useSearchState(clash, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('pj x');
            });
            expect(result.current.searchMode.mode).toBe('argument');
        });
    });

    describe('argument mode transition', () => {
        const aliasCmd = makeCmd('Open URL', 'open-url', 'open');
        const commands = [aliasCmd, makeCmd('GitHub')];

        it('transitions to argument mode when alias + space is typed', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('open ');
            });
            expect(result.current.searchMode.mode).toBe('argument');
            expect(result.current.argumentMode?.alias).toBe('open');
            expect(result.current.argumentMode?.command.id).toBe('open-url');
        });

        it('stays in search mode while typing the alias (no trailing space)', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('open');
            });
            expect(result.current.searchMode.mode).toBe('search');
        });

        it('stays in argument mode when typing args after the alias prefix', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('open ');
            });
            act(() => {
                result.current.handleQueryChange('open https://example.com');
            });
            expect(result.current.searchMode.mode).toBe('argument');
        });

        it('puts the typed URL first and selects it, ahead of the matches', () => {
            const list = [makeCmd('Example site')];
            const { result } = renderHook(() => useSearchState(list, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('https://example.com');
            });
            expect(result.current.results[0].command.command).toBe('https://example.com');
            expect(result.current.selectedIndex).toBe(0);
        });

        it('argumentMode is null outside argument mode', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            expect(result.current.argumentMode).toBeNull();
            act(() => {
                result.current.handleQueryChange('git');
            });
            expect(result.current.argumentMode).toBeNull();
        });
    });

    describe('resetState', () => {
        const commands = [makeCmd('GitHub')];

        it('resets to idle with empty query', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('git');
            });
            act(() => {
                result.current.resetState();
            });
            expect(result.current.query).toBe('');
            expect(result.current.searchMode.mode).toBe('idle');
        });

        it('resets from argument mode to idle', () => {
            const aliasCmd = makeCmd('Open URL', 'open-url', 'open');
            const { result } = renderHook(() => useSearchState([aliasCmd], THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('open ');
            });
            expect(result.current.searchMode.mode).toBe('argument');
            act(() => {
                result.current.resetState();
            });
            expect(result.current.searchMode.mode).toBe('idle');
            expect(result.current.query).toBe('');
        });
    });

    describe('moveSelection', () => {
        const commands = [makeCmd('Alpha'), makeCmd('Beta'), makeCmd('Gamma')];

        it('moves selection down', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('a');
            });
            const initialIndex = result.current.selectedIndex;
            act(() => {
                result.current.moveSelection('down');
            });
            expect(result.current.selectedIndex).toBe(initialIndex + 1);
        });

        it('wraps selection down from last to first', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('a');
            });
            const count = result.current.results.length;
            expect(count).toBeGreaterThan(1);
            // move to last
            for (let i = 0; i < count - 1; i++) {
                act(() => result.current.moveSelection('down'));
            }
            expect(result.current.selectedIndex).toBe(count - 1);
            act(() => {
                result.current.moveSelection('down');
            });
            expect(result.current.selectedIndex).toBe(0);
        });

        it('wraps selection up from first to last', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.handleQueryChange('a');
            });
            const count = result.current.results.length;
            expect(count).toBeGreaterThan(1);
            act(() => {
                result.current.moveSelection('up');
            });
            expect(result.current.selectedIndex).toBe(count - 1);
        });

        it('does not change index when not in search mode', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX));
            act(() => {
                result.current.moveSelection('down');
            });
            expect(result.current.searchMode.mode).toBe('idle');
            expect(result.current.selectedIndex).toBe(0);
        });
    });

    describe('commands prop change', () => {
        it('recomputes search results when commands change', () => {
            const initial = [makeCmd('Alpha')];
            const { result, rerender } = renderHook(
                ({ cmds }: { cmds: Command[] }) => useSearchState(cmds, THRESHOLD, MAX),
                { initialProps: { cmds: initial } },
            );
            act(() => {
                result.current.handleQueryChange('beta');
            });
            expect(result.current.results.length).toBe(0);

            rerender({ cmds: [makeCmd('Alpha'), makeCmd('Beta')] });

            expect(result.current.results.some((r) => r.command.name === 'Beta')).toBe(true);
        });
    });

    describe('frequent commands before typing', () => {
        const commands = [makeCmd('Alpha'), makeCmd('Beta'), makeCmd('Gamma')];
        const usage = {
            Alpha: { count: 1, lastUsed: Date.now() },
            Gamma: { count: 8, lastUsed: Date.now() },
        };

        it('lists the commands that were run, most used first', () => {
            const { result } = renderHook(() =>
                useSearchState(commands, THRESHOLD, MAX, usage, true),
            );
            expect(result.current.searchMode.mode).toBe('idle');
            expect(result.current.results.map((r) => r.command.name)).toEqual(['Gamma', 'Alpha']);
        });

        it('lists nothing when switched off', () => {
            const { result } = renderHook(() => useSearchState(commands, THRESHOLD, MAX, usage));
            expect(result.current.results).toEqual([]);
        });

        it('moves the selection through the list and wraps around', () => {
            const { result } = renderHook(() =>
                useSearchState(commands, THRESHOLD, MAX, usage, true),
            );
            act(() => result.current.moveSelection('down'));
            expect(result.current.selectedIndex).toBe(1);
            act(() => result.current.moveSelection('down'));
            expect(result.current.selectedIndex).toBe(0);
            act(() => result.current.moveSelection('up'));
            expect(result.current.selectedIndex).toBe(1);
        });

        it('starts from the top again after a reset', () => {
            const { result } = renderHook(() =>
                useSearchState(commands, THRESHOLD, MAX, usage, true),
            );
            act(() => result.current.moveSelection('down'));
            act(() => result.current.resetState());
            expect(result.current.selectedIndex).toBe(0);
        });

        it('returns to the list when the query is cleared', () => {
            const { result } = renderHook(() =>
                useSearchState(commands, THRESHOLD, MAX, usage, true),
            );
            act(() => result.current.handleQueryChange('beta'));
            expect(result.current.results.map((r) => r.command.name)).toEqual(['Beta']);
            act(() => result.current.handleQueryChange(''));
            expect(result.current.results.map((r) => r.command.name)).toEqual(['Gamma', 'Alpha']);
        });
    });
});
