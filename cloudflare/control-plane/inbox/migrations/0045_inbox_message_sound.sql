-- NULL retains the previous platform behaviour for old Inbox registrations.
ALTER TABLE inbox_push_devices ADD COLUMN message_sound INTEGER CHECK (message_sound IN (0,1));
