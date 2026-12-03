-- The last step of a deploy, on the home pool, after every node of every pool
-- runs the new build: orphan each resource that the build does not declare.
-- $1 is the comma-separated list of the declared names (RESOURCE_NAMES).
-- One statement keyed on the active state: a concurrent edit of another column
-- is kept, and a resource that is already orphaned is not written.
-- An empty $1 orphans every resource: the caller refuses it.
UPDATE settings.resources
SET is_orphaned = true
WHERE is_orphaned = false
  AND name <> ALL (string_to_array($1, ','))
RETURNING name;
