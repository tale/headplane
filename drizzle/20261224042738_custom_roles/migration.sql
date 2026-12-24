CREATE TABLE `custom_roles` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL UNIQUE,
	`permissions` text NOT NULL
);
