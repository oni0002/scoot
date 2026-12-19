import React, { useEffect, useId, useState } from 'react';
import { LuFolder, LuTriangleAlert } from 'react-icons/lu';
import { TauriAPI } from '../../tauri';
import { useNotificationContext } from '../../context/NotificationContext';
import { Settings } from '../../types';
import { LOCAL_PATHS_SECTION_ID } from '../../constants';
import {
    ADD_BUTTON,
    LIST_ROW,
    LIST_SURFACE,
    RemoveButton,
    Row,
    Section,
    TextListRow,
} from '../SettingsLayout';
import { NumberInput } from './NumberInput';

interface LocalPathsSectionProps {
    settings: Settings;
    onChange: (settings: Settings) => void;
}

// Rust 側は大文字小文字を区別せずに比べるので、大文字小文字だけ違う値は足さない
const withAdded = (list: string[], values: string[]): string[] =>
    values.reduce(
        (acc, value) =>
            value && !acc.some((v) => v.toLowerCase() === value.toLowerCase())
                ? [...acc, value]
                : acc,
        list,
    );

// Alias を付けない登録フォルダの入口の名前。src-tauri/src/commands/local_path.rs の default_scope と揃える
const defaultScope = (path: string): string =>
    (path.split(/[\\/]/).filter(Boolean).pop() ?? '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/** 拡張子の欄。入力中は打ったままの文字を見せ、離れたら保存される形(ドットなし・重複なし)で見せる */
const ExtensionsInput: React.FC<{
    id: string;
    value: string[];
    onChange: (extensions: string[]) => void;
}> = ({ id, value, onChange }) => {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <input
            id={id}
            type="text"
            autoComplete="off"
            className="input input-sm w-44 placeholder:italic"
            placeholder={draft === null ? 'No files' : 'md, pdf, or * for all files'}
            value={draft ?? value.join(', ')}
            onFocus={() => setDraft(value.join(', '))}
            onChange={(e) => {
                setDraft(e.target.value);
                onChange(
                    withAdded(
                        [],
                        e.target.value.split(/[,\s]+/).map((ext) => ext.replace(/^\./, '')),
                    ),
                );
            }}
            onBlur={() => setDraft(null)}
        />
    );
};

export const LocalPathsSection: React.FC<LocalPathsSectionProps> = ({ settings, onChange }) => {
    const { reportError } = useNotificationContext();
    const ids = { depth: useId(), extensions: useId(), folders: useId() };
    const local = settings.localPaths;
    const update = (patch: Partial<Settings['localPaths']>) =>
        onChange({ ...settings, localPaths: { ...local, ...patch } });
    // 追加するパスの入力欄。閉じている間は null
    const [draft, setDraft] = useState<string | null>(null);
    // 直近の読み込みが上限で止まったか。いま編集中の値ではなく、読み込んだ結果の話
    const [truncated, setTruncated] = useState(false);
    useEffect(() => {
        TauriAPI.getLocalPathsTruncated()
            .then(setTruncated)
            .catch(() => setTruncated(false));
    }, []);

    // 前後の空白を落とし、空なら黙って閉じる
    const confirmDraft = () => {
        const path = draft?.trim();
        if (path) update({ entries: [...local.entries, { path }] });
        setDraft(null);
    };

    const chooseDirectory = async () => {
        try {
            const selected = await TauriAPI.pickPath(true);
            if (selected) setDraft(selected);
        } catch (err) {
            reportError('choose a folder', err);
        }
    };

    return (
        <Section
            title="Files and Folders"
            id={LOCAL_PATHS_SECTION_ID}
            enabled={{ value: local.enabled, onChange: (enabled) => update({ enabled }) }}
        >
            {local.enabled && truncated && (
                <p role="status" className="flex items-start gap-1 px-3 py-3 text-xs">
                    <LuTriangleAlert size={16} className="flex-none text-warning" />
                    Too many files to load them all, so only the shallowest are listed. Lower Depth,
                    add Excluded names, or narrow Extensions.
                </p>
            )}
            <div className="px-3 py-3">
                <p className="select-none text-sm">Directories</p>
                <p className="text-xs text-subtle">
                    Search shows a few matches from these folders. To search one folder fully, pick
                    its Search in row, or type its alias (the folder name by default) before a
                    keyword.
                </p>
                <ul className={`mt-2 ${LIST_SURFACE}`} aria-label="Directories">
                    {local.entries.map((entry, i) => (
                        <li key={i} className={LIST_ROW}>
                            {/* 長いパスは折り返す。大事なのは末尾 */}
                            <span className="min-w-0 flex-1 break-all font-mono leading-5">
                                {entry.path}
                            </span>
                            <input
                                type="text"
                                autoComplete="off"
                                className="input input-xs w-28 flex-none font-mono"
                                aria-label={`Alias for ${entry.path}`}
                                placeholder={defaultScope(entry.path)}
                                value={entry.alias ?? ''}
                                onChange={(e) =>
                                    update({
                                        entries: local.entries.map((x, j) =>
                                            j === i ? { ...x, alias: e.target.value } : x,
                                        ),
                                    })
                                }
                            />
                            <RemoveButton
                                name={entry.path}
                                onClick={() =>
                                    update({ entries: local.entries.filter((_, j) => j !== i) })
                                }
                            />
                        </li>
                    ))}
                    {draft !== null && (
                        <li className={LIST_ROW}>
                            <input
                                autoFocus
                                type="text"
                                autoComplete="off"
                                className="input input-xs min-w-0 flex-1 bg-transparent font-mono"
                                aria-label="New path"
                                placeholder="Add a folder path"
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') confirmDraft();
                                    if (e.key === 'Escape') {
                                        // 画面ではなく、この欄だけを閉じる
                                        e.preventDefault();
                                        setDraft(null);
                                    }
                                }}
                            />
                            <button
                                type="button"
                                className="btn btn-ghost btn-xs btn-square flex-none"
                                onClick={chooseDirectory}
                                aria-label="Choose a folder"
                                title="Choose a folder"
                            >
                                <LuFolder size={14} />
                            </button>
                            <button
                                type="button"
                                className="btn btn-primary btn-xs flex-none"
                                onClick={confirmDraft}
                            >
                                Add
                            </button>
                        </li>
                    )}
                </ul>
                <button
                    type="button"
                    className={ADD_BUTTON}
                    onClick={() => setDraft('')}
                    disabled={draft !== null}
                >
                    Add path
                </button>
            </div>
            <Row
                label="Depth"
                htmlFor={ids.depth}
                description="Levels below each folder to scan, 1 to 10."
            >
                {/* max は src-tauri/src/settings/domain.rs の MAX_LOCAL_PATH_DEPTH と揃える */}
                <NumberInput
                    id={ids.depth}
                    min={1}
                    max={10}
                    value={local.depth}
                    onChange={(depth) => update({ depth })}
                />
            </Row>
            <Row
                label="Extensions"
                htmlFor={ids.extensions}
                description="File types to list. * lists every file."
            >
                <ExtensionsInput
                    id={ids.extensions}
                    value={local.extensions}
                    onChange={(extensions) => update({ extensions })}
                />
            </Row>
            <Row label="Folders" htmlFor={ids.folders} description="List folders as well as files.">
                <input
                    id={ids.folders}
                    type="checkbox"
                    className="toggle"
                    checked={local.includeFolders}
                    onChange={(e) => update({ includeFolders: e.target.checked })}
                />
            </Row>
            <TextListRow
                label="Excluded names"
                description="Files and folders skipped with everything inside."
                items={local.excludeNames}
                onRemove={(idx) =>
                    update({ excludeNames: local.excludeNames.filter((_, i) => i !== idx) })
                }
                addLabel="Add name"
                inputLabel="New excluded name"
                placeholder="e.g. node_modules"
                onAdd={(text) => update({ excludeNames: withAdded(local.excludeNames, [text]) })}
            />
        </Section>
    );
};
