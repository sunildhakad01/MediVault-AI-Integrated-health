import * as React from 'react';
import { cn } from '../../lib/cn';

/**
 * A labelled form field: the label is programmatically tied to the control, help text and
 * the error are attached with aria-describedby, and the error is announced (role="alert").
 * The control receives { id, "aria-describedby", "aria-invalid" } through the render prop.
 */
export interface FieldProps {
  label: React.ReactNode;
  /** Shown under the label; not a placeholder substitute. */
  help?: React.ReactNode;
  error?: string | null;
  required?: boolean;
  className?: string;
  /** Stable id for the control (generated when omitted). */
  id?: string;
  children: (control: ControlProps) => React.ReactNode;
}
export interface ControlProps {
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  'aria-required'?: boolean;
}

export function Field({ label, help, error, required, className, id, children }: FieldProps) {
  const auto = React.useId();
  const controlId = id ?? `f${auto.replace(/:/g, '')}`;
  const helpId = help ? `${controlId}-help` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('space-y-1', className)}>
      <label htmlFor={controlId} className="block text-sm font-medium text-gray-900">
        {label}
        {required && (
          <span className="text-red-700" aria-hidden="true">
            {' '}
            *
          </span>
        )}
      </label>
      {help && (
        <p id={helpId} className="text-xs text-gray-600">
          {help}
        </p>
      )}
      {children({
        id: controlId,
        'aria-describedby': describedBy,
        ...(error && { 'aria-invalid': true }),
        ...(required && { 'aria-required': true }),
      })}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}

const control =
  'w-full rounded-xl border border-gray-400 bg-white px-3 py-2 text-sm text-gray-900 min-h-[44px] ' +
  'placeholder:text-gray-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 ' +
  'aria-[invalid=true]:border-red-700 disabled:bg-gray-100';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...props },
  ref,
) {
  return <input ref={ref} className={cn(control, className)} {...props} />;
});

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return <textarea ref={ref} className={cn(control, 'min-h-[88px]', className)} {...props} />;
  },
);

/** Native select (fully accessible, works with any assistive technology). */
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...props }, ref) {
    return (
      <select ref={ref} className={cn(control, 'pr-8', className)} {...props}>
        {children}
      </select>
    );
  },
);

export const DateField = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function DateField(props, ref) {
    return <Input ref={ref} type="date" {...props} />;
  },
);
