import React from 'react';
import { formatActivityTime, type ActivityEvent, type ActivityDetailField } from '../../lib/sessions/sessionActivity';

const IDENTIFIER_LABELS: Record<string, string> = {
  eventId: 'Recorded event ID',
  callId: 'Tool call ID',
  agentId: 'Agent ID',
  parentToolCallId: 'Parent tool call ID',
  turnId: 'Turn ID',
  subagentId: 'Subagent ID',
  parentAgentId: 'Parent agent ID',
};
const CORRELATION_LABELS = {
  matched: 'Explicitly matched recorded events',
  unmatched: 'No match in this displayed window',
  ambiguous: 'Ambiguous / reused scoped ID',
  out_of_order: 'Out-of-order start/completion',
  not_applicable: 'Not an execution start/completion pair',
};

function Field({ field }: { field: ActivityDetailField }) {
  return (
    <section className="space-y-1.5">
      <h5 className="text-[11px] font-semibold text-canvas-text">
        {field.label}
        {field.redacted && <span className="ml-2 font-normal text-amber-300">Redacted</span>}
        {field.truncated && <span className="ml-2 font-normal text-amber-300">Truncated</span>}
      </h5>
      {field.state === 'unavailable' ? (
        <p className="text-xs text-canvas-muted">Not recorded / unavailable in this displayed window.</p>
      ) : field.state === 'omitted' ? (
        <p className="text-xs text-canvas-muted">Binary or opaque payload omitted.</p>
      ) : (
        <>
          {field.state === 'empty' && <p className="text-xs text-canvas-muted">Recorded empty value.</p>}
          {field.state === 'redacted' && <p className="text-xs text-canvas-muted">Credential value redacted by the server.</p>}
          {field.value && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-md border border-canvas-border bg-canvas-surface p-3 font-mono text-xs text-canvas-text">
              {field.value}
            </pre>
          )}
        </>
      )}
      {field.truncated && (
        <p className="text-[11px] text-amber-300">
          This is a shortened preview; field, excerpt, collection, depth, or node limits were reached.
          {field.format === 'json' && ' A clipped JSON preview is not a complete JSON document.'}
        </p>
      )}
    </section>
  );
}

export default function ActivityEventDetails({ event }: { event: ActivityEvent }) {
  const detail = event.execution;
  return (
    <details className="mt-3 rounded-md border border-canvas-border" data-activity-details={event.id}>
      <summary
        aria-label={`Inspect execution details: ${event.title}`}
        className="cursor-pointer rounded-md px-3 py-2 text-xs text-canvas-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-canvas-accent"
      >
        Execution details
        {detail?.status === 'available' && detail.redacted && <span className="ml-2 text-amber-300">Redacted</span>}
        {(detail?.status === 'omitted' || (detail?.status === 'available' && detail.truncated))
          && <span className="ml-2 text-amber-300">Limited preview</span>}
      </summary>
      <div className="space-y-4 border-t border-canvas-border p-3">
        {!detail ? (
          <p className="text-xs text-canvas-muted">
            Detailed payloads are unavailable in this snapshot (metadata-only or legacy event).
          </p>
        ) : detail.status === 'omitted' ? (
          <p className="text-xs text-amber-300">{detail.reason}</p>
        ) : (
          <>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11px] text-canvas-muted">
              <dt>Event type</dt><dd className="break-all">{detail.eventType}</dd>
              <dt>Recorded at</dt><dd>{detail.recordedAt ? formatActivityTime(detail.recordedAt) : 'Timestamp unavailable'}</dd>
              {Object.entries(detail.identifiers).map(([key, value]) => (
                <React.Fragment key={key}>
                  <dt>{IDENTIFIER_LABELS[key] || key}</dt><dd className="break-all">{value}</dd>
                </React.Fragment>
              ))}
              <dt>Correlation</dt><dd>{CORRELATION_LABELS[detail.correlation]}</dd>
              {detail.relatedEventId && <><dt>Matching event</dt><dd className="break-all">{detail.relatedEventId}</dd></>}
              <dt>Started</dt><dd>{detail.startedAt ? formatActivityTime(detail.startedAt) : 'Not recorded in this window'}</dd>
              <dt>Completed</dt><dd>{detail.completedAt ? formatActivityTime(detail.completedAt) : 'Not recorded in this window'}</dd>
              <dt>Duration</dt><dd>{detail.durationMs === null ? 'Unavailable — no trustworthy elapsed time' : `${detail.durationMs.toLocaleString()} ms`}</dd>
            </dl>
            {detail.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-4 text-xs text-canvas-muted">
                {detail.notes.map((note) => <li key={note}>{note}</li>)}
              </ul>
            )}
            {detail.fields.map((field) => <Field key={field.name} field={field} />)}
          </>
        )}
      </div>
    </details>
  );
}
