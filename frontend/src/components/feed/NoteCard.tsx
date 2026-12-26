import { Link, useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import Badge from '../ui/Badge';
import Card from '../ui/Card';
import type { NoteListItem } from '../../types';
import './NoteCard.css';

interface NoteCardProps {
  note: NoteListItem;
  onDelete: (id: string) => void;
}

export default function NoteCard({ note, onDelete }: NoteCardProps) {
  const navigate = useNavigate();
  const dateLabel = formatDistanceToNow(new Date(note.updated_at), { addSuffix: true });

  return (
    <Card className="note-card">
      <div className="note-card__header">
        <div className="note-card__badges">
          <Badge category={note.category} />
          {note.is_public && (
            <span className="note-card__shared-badge" title="Shared via public link">
              <i className="fa-solid fa-link" aria-hidden="true" /> Shared
            </span>
          )}
        </div>
        <span className="note-card__date">{dateLabel}</span>
      </div>
      <h3 className="note-card__title">
        <Link to={`/editor/${note.id}`} className="note-card__title-link">
          {note.title || 'Untitled'}
        </Link>
      </h3>
      <p className="note-card__excerpt">{note.content_text || 'No content yet'}</p>
      <div className="note-card__actions">
        <button
          type="button"
          className="note-card__action"
          onClick={() => navigate(`/editor/${note.id}`)}
          aria-label="Edit note"
          title="Edit note"
        >
          <i className="fa-solid fa-pen-to-square" />
        </button>
        <button
          type="button"
          className="note-card__action note-card__action--danger"
          onClick={() => onDelete(note.id)}
          aria-label="Delete note"
          title="Move to bin"
        >
          <i className="fa-solid fa-trash" />
        </button>
      </div>
    </Card>
  );
}
