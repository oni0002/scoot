import React from 'react';
import { LuCopy } from 'react-icons/lu';
import { Command } from '../types';
import { SELECTED_ROW_CLASS } from '../constants';
import { expandTemplate, missingSlots, slotsOf, unusedArgs } from '../command';

interface ArgumentPanelProps {
    command: Command;
    args: string[];
    /** Copies the expanded command; the same action as Ctrl+C. */
    onCopy?: () => void;
}

const SLOT_CLASS = 'rounded-sm bg-base-content/15 px-1';

const VERB: Record<string, string> = { url: 'Opens', file: 'Opens', command: 'Runs' };

const statusFor = (command: Command, args: string[]): string | null => {
    const missing = missingSlots(command.command, args);
    if (missing.length > 0) return `Waiting for ${missing.join(', ')}. Type it after the alias.`;

    const unused = unusedArgs(command.command, args);
    if (unused.length > 0) {
        const takes = slotsOf(command.command).join(', ');
        const quoted = unused.map((a) => `"${a}"`).join(', ');
        return `${quoted} ${unused.length > 1 ? 'are' : 'is'} not used: this command only takes ${takes || 'no arguments'}.`;
    }
    return null;
};

/** Shown instead of results once an alias is entered: what will run, and what is still missing. */
export const ArgumentPanel: React.FC<ArgumentPanelProps> = ({ command, args, onCopy }) => {
    const urlEncode = command.category === 'url';
    const status = statusFor(command, args);
    const missing = missingSlots(command.command, args).length > 0;

    return (
        <div className="space-y-2">
            {/* One frame: the selected-row look, extended down to hold what the alias will do */}
            <div className={`rounded-lg ${SELECTED_ROW_CLASS}`}>
                {/* Mouse convenience, like the row buttons: Ctrl+C is the keyboard path, named in the hint bar.
                    top-1.5 is off the spacing steps on purpose: it centers the 24px button on the
                    36px first line, and the frame is taller than that line, so top-1/2 would not. */}
                <div aria-hidden="true" className="absolute right-2 top-1.5 z-[1]">
                    <button
                        type="button"
                        tabIndex={-1}
                        onClick={onCopy}
                        className="btn btn-ghost btn-xs btn-square p-1"
                        title="Copy"
                        aria-label="Copy result"
                    >
                        <LuCopy size={14} />
                    </button>
                </div>
                <div className="flex items-center gap-2 p-2">
                    <div className="text-sm truncate">{command.name}</div>
                    <div className="text-xs truncate flex-1 min-w-0 text-subtle">
                        {command.description}
                    </div>
                    {/* Where the result rows put it; the margin keeps it clear of the copy button */}
                    {command.alias && (
                        <div className="badge badge-sm badge-primary shrink-0 mr-8">
                            {command.alias}
                        </div>
                    )}
                </div>

                <div className="px-2 pb-2">
                    <div className="flex items-center gap-2 rounded-md bg-base-100 py-1 pl-2 pr-1 text-xs">
                        {/* The verb only needs to be seen for shell commands; a URL or path reads as opening */}
                        <span className={command.category === 'command' ? 'text-muted' : 'sr-only'}>
                            {VERB[command.category] ?? 'Runs'}
                        </span>
                        <span className="min-w-0 flex-1 font-mono break-all">
                            {expandTemplate(command.command, args, urlEncode).map((part, i) =>
                                part.filled ? (
                                    <span key={i} className="font-bold text-accent">
                                        {part.text}
                                    </span>
                                ) : part.slot ? (
                                    <span key={i} className={SLOT_CLASS}>
                                        {part.text}
                                    </span>
                                ) : (
                                    <span key={i}>{part.text}</span>
                                ),
                            )}
                        </span>
                    </div>
                </div>
            </div>

            {/* A missing argument is already visible as the {$n} chip, so it is only announced; a dropped
                argument has no visual cue, so that one is written out. */}
            <p role="status" className={missing ? 'sr-only' : 'text-xs min-h-4'}>
                {status}
            </p>
        </div>
    );
};
