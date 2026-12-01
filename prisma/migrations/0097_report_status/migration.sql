-- Reports can be handled: open until staff resolve or dismiss them, with who
-- did it, when and a note.
ALTER TABLE reports
  ADD COLUMN status VARCHAR(16) NOT NULL DEFAULT 'open',
  ADD COLUMN handledBy INT NULL,
  ADD COLUMN handledAt DATETIME(3) NULL,
  ADD COLUMN resolutionNote TEXT NULL,
  ADD INDEX reports_status_idx (status, reportDateTime);
