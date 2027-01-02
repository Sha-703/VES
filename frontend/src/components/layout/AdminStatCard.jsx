import React from 'react';

export default function AdminStatCard({ title, value, badge, hint, icon, tone = 'blue', spark = [4, 7, 5, 9, 8, 12, 11] }) {
  const max = Math.max(...spark, 1);
  const points = spark.map((n, i) => `${(i / (spark.length - 1)) * 90},${26 - (n / max) * 22}`).join(' ');
  return (
    <article className={`admin-stat admin-stat--${tone}`}>
      <div className="admin-stat__top">
        <span className="admin-stat__icon" aria-hidden="true">{icon}</span>
        {badge && <span className="admin-stat__badge">{badge}</span>}
      </div>
      <div className="admin-stat__title">{title}</div>
      <div className="admin-stat__value">{value}</div>
      <div className="admin-stat__foot">
        <span>{hint}</span>
        <svg className="admin-stat__spark" viewBox="0 0 90 28" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </article>
  );
}
