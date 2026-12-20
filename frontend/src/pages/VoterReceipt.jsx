import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Alert } from '../components/FormComponents';
import { getVoteReceipt } from '../services/api';

const formatDateTime = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });

/** Attestation de participation : prouve qu'on a voté, sans jamais indiquer pour qui. */
export default function VoterReceipt() {
  const { electionId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [receipt, setReceipt] = useState(null);
  const [error, setError] = useState('');
  const justVoted = Boolean(location.state?.justVoted);

  useEffect(() => {
    if (!localStorage.getItem('voter_token')) { navigate('/voter/login'); return; }
    getVoteReceipt(electionId)
      .then((res) => setReceipt(res.data))
      .catch((err) => setError(err.response?.status === 404
        ? "Aucun vote enregistré pour cette élection avec votre compte."
        : "Impossible de charger l'attestation pour le moment."));
  }, [electionId, navigate]);

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      {justVoted && (
        <Alert type="success">
          <strong>Votre vote a bien été enregistré. Merci !</strong> Conservez la référence ci-dessous comme preuve de participation.
        </Alert>
      )}
      {error && <Alert type="error">{error}</Alert>}

      {receipt && (
        <article className="card receipt" aria-labelledby="receipt-title">
          <h1 id="receipt-title" style={{ fontSize: '1.5rem', marginTop: 0 }}>Attestation de participation</h1>
          <p style={{ marginBottom: 16 }}>
            Il est certifié que <strong>{receipt.voter_name || receipt.voter_identifier}</strong>
            {receipt.voter_name ? <> (matricule {receipt.voter_identifier})</> : null} a pris part au vote{receipt.round > 1 ? ' (2e tour)' : ''} de l'élection
            {' '}<strong>« {receipt.election_title} »</strong> organisée par <strong>{receipt.institution}</strong>,
            le {formatDateTime(receipt.voted_at)}.
          </p>
          <div className="receipt__ref">
            <span className="muted" style={{ fontSize: 13 }}>Référence de participation</span>
            <code style={{ fontSize: '1.15rem', fontWeight: 700, wordBreak: 'break-all' }}>{receipt.reference}</code>
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 16 }}>
            Cette attestation ne mentionne pas votre choix : le secret du vote est garanti. Son authenticité peut être
            vérifiée par n'importe qui avec la référence ci-dessus.
          </p>
          <div className="btn-row no-print" style={{ marginTop: 18 }}>
            <button className="btn-primary" onClick={() => window.print()}>Imprimer / enregistrer en PDF</button>
            <Link to="/voter/ballots" className="button btn-secondary">Retour aux scrutins</Link>
          </div>
          <p className="no-print" style={{ marginTop: 14, fontSize: 14 }}>
            <Link to={`/verify?ref=${encodeURIComponent(receipt.reference)}`}>Vérifier l'authenticité de cette attestation</Link>
          </p>
        </article>
      )}
    </div>
  );
}
