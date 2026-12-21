import React from 'react';

/** Petit indicateur de chargement, accessible aux lecteurs d'écran. */
export function Spinner({ small = false, label = 'Chargement' }) {
  return (
    <span
      className={`ves-spinner${small ? ' ves-spinner--small' : ''}`}
      role="status"
      aria-label={label}
      aria-live="polite"
    />
  );
}

/** Bouton qui affiche un spinner et un texte pendant une action asynchrone. */
export const LoadingButton = React.forwardRef(function LoadingButton({
  loading = false,
  loadingText = 'Chargement…',
  disabled = false,
  children,
  className = 'btn-primary',
  type = 'button',
  ...props
}, ref) {
  return (
    <button
      ref={ref}
      type={type}
      className={`${className} ves-loading-button`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <Spinner small label={loadingText} />}
      <span>{loading ? loadingText : children}</span>
    </button>
  );
});

/** Bloc de chargement utilisé pendant le chargement initial d'une page ou d'une liste. */
export function LoadingBlock({ message = 'Chargement…' }) {
  return (
    <div className="ves-loading-block" role="status" aria-live="polite">
      <Spinner label={message} />
      <span>{message}</span>
    </div>
  );
}
