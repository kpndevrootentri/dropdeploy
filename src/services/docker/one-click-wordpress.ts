import { createHash } from 'node:crypto';
import { ONE_CLICK_WORDPRESS_CONFIG, WORDPRESS_CONFIG_FILE, wordpressServerConfig } from './dockerfile.templates';

/*
 * One-click WordPress: a site made from a name alone. Every such site runs this
 * one image, built once per server, in its own container with its own /data
 * volume, so nothing is cloned or built per site. Core is the image's and owned
 * by root. Each site's wp-content (themes, plugins, uploads) and its SQLite
 * database live on its volume, so the owner can install plugins from wp-admin.
 */

/**
 * Runs on every start. A new site gets WordPress's default themes and plugins,
 * copied under a temporary name first so a start cut short never leaves half a
 * wp-content. The platform's own files are put back each time, by a rename, as
 * during a redeploy the old container still serves from this volume.
 */
const START_SCRIPT = `#!/bin/sh
set -e
if [ ! -d /data/wp-content ]; then
  rm -rf /data/wp-content.new
  cp -R /usr/src/dropdeploy/wp-content /data/wp-content.new
  mv /data/wp-content.new /data/wp-content
fi
mkdir -p /data/database /data/wp-content/uploads /data/wp-content/mu-plugins
cp /usr/src/dropdeploy/db.php /data/wp-content/db.php.new
mv -f /data/wp-content/db.php.new /data/wp-content/db.php
cp /usr/src/dropdeploy/entrify-core-updates.php /data/wp-content/mu-plugins/entrify-core-updates.php.new
mv -f /data/wp-content/mu-plugins/entrify-core-updates.php.new /data/wp-content/mu-plugins/entrify-core-updates.php
exec apache2-foreground
`;

/** Core is read-only in the container, so a core update from wp-admin could only fail. */
const CORE_UPDATES_PLUGIN = `<?php
/**
 * Plugin Name: Entrify core updates
 * Description: WordPress core comes from the platform's image and is updated there, so wp-admin does not offer core updates.
 */
add_filter('map_meta_cap', function ($caps, $cap) {
    return $cap === 'update_core' ? ['do_not_allow'] : $caps;
}, 10, 2);
`;

// 3 Apache workers, not the repo template's 6: with heavy plugins, 6 got processes OOM-killed in 256 MB.
// The SQLite driver stays in the image, outside wp-content, so it is not a
// plugin an owner can delete; db.php points at it.
const DOCKERFILE = `
FROM wordpress:7.1-php8.3-apache
RUN cp -a --no-preserve=ownership /usr/src/wordpress/. /var/www/wordpress/ \\
 && mkdir /usr/src/dropdeploy \\
 && mv /var/www/wordpress/wp-content /usr/src/dropdeploy/wp-content \\
 && curl -fsSL -o /tmp/sqlite.zip https://downloads.wordpress.org/plugin/sqlite-database-integration.3.1.0.zip \\
 && php -r '$z = new ZipArchive(); ($z->open("/tmp/sqlite.zip") === true && $z->extractTo("/usr/src/dropdeploy")) || exit(1);' \\
 && rm /tmp/sqlite.zip \\
 && sed 's#{SQLITE_IMPLEMENTATION_FOLDER_PATH}#/usr/src/dropdeploy/sqlite-database-integration#' \\
    /usr/src/dropdeploy/sqlite-database-integration/db.copy > /usr/src/dropdeploy/db.php
COPY ${WORDPRESS_CONFIG_FILE} /var/www/wordpress/wp-config.php
COPY entrify-core-updates.php /usr/src/dropdeploy/entrify-core-updates.php
COPY dropdeploy-start.sh /usr/local/bin/dropdeploy-start
RUN chmod 755 /usr/local/bin/dropdeploy-start \\
 && sed -i 's/^Listen 80$/Listen 8080/' /etc/apache2/ports.conf \\
 && sed -i -e 's/<VirtualHost \\*:80>/<VirtualHost *:8080>/' -e 's#/var/www/html#/var/www/wordpress#' /etc/apache2/sites-available/000-default.conf \\
${wordpressServerConfig(3, '/data/wp-content/uploads', [
  'Alias /wp-content /data/wp-content',
  '<Directory /data/wp-content>',
  '  Options FollowSymLinks',
  '  AllowOverride All',
  '  Require all granted',
  '</Directory>',
  '<Directory /var/www/wordpress>',
  '  RewriteEngine On',
  '  RewriteRule ^index\\.php$ - [L]',
  '  RewriteCond %{REQUEST_FILENAME} !-f',
  '  RewriteCond %{REQUEST_FILENAME} !-d',
  '  RewriteRule . /index.php [L]',
  '</Directory>',
])} \\
 && mkdir -p /data && chown www-data:www-data /data
USER www-data
EXPOSE 8080
CMD ["dropdeploy-start"]
`.trim();

const FILES: Record<string, string> = {
  Dockerfile: DOCKERFILE,
  [WORDPRESS_CONFIG_FILE]: ONE_CLICK_WORDPRESS_CONFIG,
  'dropdeploy-start.sh': START_SCRIPT,
  'entrify-core-updates.php': CORE_UPDATES_PLUGIN,
};

/** Not `dropdeploy/<slug>`, the repository of project images, so no project's cleanup can match it. */
const SHARED_REPOSITORY = 'dropdeploy-shared/';

/**
 * The shared image and its build context. Tagged by content: a changed template
 * builds a new image, and running sites keep the old one until redeployed.
 * ponytail: superseded images stay on disk; remove one by hand once no container uses it.
 */
export const ONE_CLICK_WORDPRESS_IMAGE = {
  name: `${SHARED_REPOSITORY}wordpress:${createHash('sha256').update(JSON.stringify(FILES)).digest('hex').slice(0, 12)}`,
  files: FILES,
};

/** Whether an image is shared by many projects, so no single project may remove it. */
export const isSharedImage = (image: string): boolean => image.startsWith(SHARED_REPOSITORY);
