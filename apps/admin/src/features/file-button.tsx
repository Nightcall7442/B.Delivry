/**
 * A file picker the keyboard can reach. A bare `<input type="file">` styled away inside a label is
 * skipped by Tab; here a real button opens the hidden input. The input is cleared after each pick,
 * so choosing the same file again (after a failed upload) still fires.
 */
'use client';

import { useRef } from 'react';
import type { ReactNode } from 'react';

export function FileButton({
  className,
  accept,
  disabled,
  onFile,
  children,
}: {
  className: string;
  accept?: string;
  disabled?: boolean;
  onFile: (file: File) => void;
  children: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {children}
      </button>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="hidden"
        tabIndex={-1}
        aria-hidden
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onFile(file);
        }}
      />
    </>
  );
}
