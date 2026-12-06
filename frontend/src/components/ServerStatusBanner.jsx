import React, { useEffect, useState } from 'react';

/**
 * Bandeau affiché quand le serveur met plus de 4 s à répondre (l'hébergement gratuit « s'endort »
 * après un moment d'inactivité et peut mettre près d'une minute à redémarrer).
 * Il est piloté par les évènements `ves:slow` / `ves:slow-end` émis par services/api.js.
 */
export default function ServerStatusBanner() {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const on = () => setSlow(true);
    const off = () => setSlow(false);
    window.addEventListener('ves:slow', on);
    window.addEventListener('ves:slow-end', off);
    return () => {
      window.removeEventListener('ves:slow', on);
      window.removeEventListener('ves:slow-end', off);
    };
  }, []);

  if (!slow) return null;
  return (
    <div className="server-banner" role="status" aria-live="polite">
      ⏳ Le serveur démarre, cela peut prendre jusqu'à une minute. Merci de patienter, ne fermez pas la page…
    </div>
  );
}
