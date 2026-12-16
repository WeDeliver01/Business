-- +goose Up
-- The platform is now called Mind my Business.
--
-- A published legal document keeps its words for good (people acknowledged exactly that text), so
-- each published one that names the platform is retired and replaced by a new minor version with
-- only the name changed. The new versions are not material: acknowledgements of the version before
-- still stand, and nobody is emailed or asked to acknowledge again. They keep the legal_reviewed
-- flag of the version they replace, since the reviewed wording is otherwise unchanged. Drafts are
-- renamed in place.
-- +goose StatementBegin
DO $$
DECLARE
  d legal_documents%ROWTYPE;
  next_version text;
BEGIN
  FOR d IN SELECT * FROM legal_documents
           WHERE status = 'published' AND (content LIKE '%Mind your Business%' OR title LIKE '%Mind your Business%')
  LOOP
    SELECT split_part(d.version, '.', 1) || '.' ||
           (coalesce(max(nullif(split_part(v.version, '.', 2), '')::int), 0) + 1)
      INTO next_version
      FROM legal_documents v
     WHERE v.document_type = d.document_type AND split_part(v.version, '.', 1) = split_part(d.version, '.', 1);

    UPDATE legal_documents SET status = 'retired' WHERE id = d.id;
    INSERT INTO legal_documents (document_type, version, title, summary, content, material, legal_reviewed, status, effective_at, published_at)
    VALUES (d.document_type, next_version,
            replace(d.title, 'Mind your Business', 'Mind my Business'),
            'The platform is now called Mind my Business. Nothing else has changed.',
            replace(d.content, 'Mind your Business', 'Mind my Business'),
            false, d.legal_reviewed, 'published', now(), now());
  END LOOP;
END $$;
-- +goose StatementEnd

UPDATE legal_documents
   SET title = replace(title, 'Mind your Business', 'Mind my Business'),
       content = replace(content, 'Mind your Business', 'Mind my Business')
 WHERE status = 'draft' AND (content LIKE '%Mind your Business%' OR title LIKE '%Mind your Business%');

UPDATE processing_purposes
   SET name = replace(name, 'Mind your Business', 'Mind my Business'),
       description = replace(description, 'Mind your Business', 'Mind my Business')
 WHERE name LIKE '%Mind your Business%' OR description LIKE '%Mind your Business%';

-- +goose Down
-- Published legal versions are never removed, so the renamed ones stay. Only the editable text
-- goes back.
UPDATE processing_purposes
   SET name = replace(name, 'Mind my Business', 'Mind your Business'),
       description = replace(description, 'Mind my Business', 'Mind your Business')
 WHERE name LIKE '%Mind my Business%' OR description LIKE '%Mind my Business%';
