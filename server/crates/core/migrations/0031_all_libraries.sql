-- "All libraries" as real library access (#412).
--
-- The web app's user editor and invite form offered an "All libraries" choice that saved an empty
-- `library_access` set (or `library_ids = '[]'` on an invite), and listed such accounts as "All
-- libraries". The server read the empty set as no library at all, so those accounts saw only IPTV.
-- The flag makes "all" explicit, including libraries added later.
ALTER TABLE users ADD COLUMN all_libraries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE invites ADD COLUMN all_libraries INTEGER NOT NULL DEFAULT 0;

-- Rows saved before the flag existed: the web app could not express "no libraries", so an empty
-- set was always shown, and meant, as "All libraries".
UPDATE users SET all_libraries = 1
 WHERE NOT EXISTS (SELECT 1 FROM library_access a WHERE a.user_id = users.id);
UPDATE invites SET all_libraries = 1 WHERE library_ids = '[]' AND used_by IS NULL;
