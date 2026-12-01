<?php
/**
 * Automaatsed uuendused ilma WordPress.org-ita.
 *
 * Allikaks võib olla GitHubi väljalase (release) või oma serveris olev
 * JSON-fail. WordPress küsib uuendusi samamoodi nagu iga teise plugina puhul —
 * uuendusteade ilmub Pluginad-lehele ja „Uuenda kohe" töötab.
 *
 * @package Wonom_Meilidisainer
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Uuenduste kontroll ja paigaldus.
 */
class WMD_Updater {

	/**
	 * Vahemälu võti.
	 */
	const TRANSIENT = 'wmd_update_info';

	/**
	 * Kui kaua tulemust hoitakse (sekundites).
	 */
	const TTL = 6 * HOUR_IN_SECONDS;

	/**
	 * Haagid.
	 */
	public static function init() {
		add_filter( 'pre_set_site_transient_update_plugins', array( __CLASS__, 'inject' ) );
		add_filter( 'plugins_api', array( __CLASS__, 'details' ), 20, 3 );
		add_filter( 'upgrader_source_selection', array( __CLASS__, 'fix_folder' ), 10, 4 );
		add_filter( 'http_request_args', array( __CLASS__, 'auth_header' ), 10, 2 );
		add_action( 'upgrader_process_complete', array( __CLASS__, 'flush' ), 10, 2 );

		// WordPressi uuenduste nimekirja lugemisel näitame oma viimast teadaolevat
		// seisu. Nii ei pea me kunagi kogu nimekirja kustutama, et WordPress meie
		// uuendust näeks — kustutamine paneks tööle kõigi pluginate uuendajad.
		// Ainult adminis: külastaja päringus seda nimekirja ei loeta.
		if ( is_admin() ) {
			add_filter( 'site_transient_update_plugins', array( __CLASS__, 'reflect' ) );
		}
	}

	/**
	 * Plugina fail WordPressi silmis.
	 *
	 * @return string
	 */
	public static function basename() {
		return plugin_basename( WMD_FILE );
	}

	/**
	 * Kausta nimi, mis peab paigalduse järel alles jääma.
	 *
	 * @return string
	 */
	public static function slug() {
		return dirname( self::basename() );
	}

	/**
	 * Valitud allikas.
	 *
	 * @return string off | github | json
	 */
	public static function source() {
		$source = (string) get_option( 'wmd_update_source', 'off' );

		return in_array( $source, array( 'github', 'json' ), true ) ? $source : 'off';
	}

	/**
	 * GitHubi isiklik võti, kui hoidla on privaatne.
	 *
	 * @return string
	 */
	private static function token() {
		return trim( (string) get_option( 'wmd_update_token', '' ) );
	}

	/**
	 * Uuenduste seaded kujundaja jaoks.
	 *
	 * @return array
	 */
	public static function settings() {
		$info = 'off' === self::source() ? null : self::remote();

		return array(
			'source'  => self::source(),
			'repo'    => (string) get_option( 'wmd_update_repo', '' ),
			'json'    => (string) get_option( 'wmd_update_json', '' ),
			'token'   => self::token() ? '********' : '',
			'current' => WMD_VERSION,
			'remote'  => $info ? $info['version'] : '',
		);
	}

	/**
	 * Seadete salvestus.
	 *
	 * @param array $input Toores sisend.
	 * @return array Uus olek kujundaja jaoks.
	 */
	public static function save_settings( $input ) {
		$source = isset( $input['source'] ) ? sanitize_key( $input['source'] ) : 'off';
		if ( ! in_array( $source, array( 'github', 'json' ), true ) ) {
			$source = 'off';
		}

		update_option( 'wmd_update_source', $source );
		update_option( 'wmd_update_repo', trim( (string) ( isset( $input['repo'] ) ? $input['repo'] : '' ), " \t\n\r/" ) );
		update_option( 'wmd_update_json', esc_url_raw( isset( $input['json'] ) ? $input['json'] : '' ) );

		// Tähekestest koosnev väärtus tähendab, et võtit ei muudetud.
		$token = isset( $input['token'] ) ? trim( (string) $input['token'] ) : '';
		if ( '********' !== $token ) {
			update_option( 'wmd_update_token', sanitize_text_field( $token ) );
		}

		// Ainult meie enda vahemälu. WordPressi üldist uuenduste nimekirja ei
		// puutu — selle kustutamine käivitaks kõigi pluginate uuenduskontrolli.
		delete_transient( self::TRANSIENT );

		return self::settings();
	}

	/**
	 * Küsib kaugallikast uusima versiooni info.
	 *
	 * @param bool $force Jäta vahemälu vahele.
	 * @return array|null
	 */
	public static function remote( $force = false ) {
		if ( 'off' === self::source() ) {
			return null;
		}

		if ( ! $force ) {
			$cached = get_transient( self::TRANSIENT );
			if ( is_array( $cached ) ) {
				return $cached;
			}
			if ( 'none' === $cached ) {
				return null;
			}
		}

		$info = 'github' === self::source() ? self::from_github() : self::from_json();

		if ( ! $info || empty( $info['version'] ) || empty( $info['package'] ) ) {
			// Ka ebaõnnestumist hoiame hetke, et katkine URL ei koormaks iga admin-lehte.
			set_transient( self::TRANSIENT, 'none', HOUR_IN_SECONDS );
			return null;
		}

		set_transient( self::TRANSIENT, $info, self::TTL );

		return $info;
	}

	/**
	 * GitHubi viimane väljalase.
	 *
	 * @return array|null
	 */
	private static function from_github() {
		$repo = trim( (string) get_option( 'wmd_update_repo', '' ), " \t\n\r/" );

		if ( ! preg_match( '#^[\w.-]+/[\w.-]+$#', $repo ) ) {
			return null;
		}

		$args = array(
			'timeout' => 15,
			'headers' => array(
				'Accept'     => 'application/vnd.github+json',
				'User-Agent' => 'wonom-meilidisainer',
			),
		);

		$token = self::token();
		if ( $token ) {
			$args['headers']['Authorization'] = 'Bearer ' . $token;
		}

		$response = wp_remote_get( 'https://api.github.com/repos/' . $repo . '/releases/latest', $args );

		if ( is_wp_error( $response ) || 200 !== (int) wp_remote_retrieve_response_code( $response ) ) {
			return null;
		}

		$body = json_decode( wp_remote_retrieve_body( $response ), true );

		if ( ! is_array( $body ) || empty( $body['tag_name'] ) ) {
			return null;
		}

		// Eelistame väljalaskele lisatud ZIP-i: seal on kaust juba õige nimega.
		$package = '';
		if ( ! empty( $body['assets'] ) && is_array( $body['assets'] ) ) {
			foreach ( $body['assets'] as $asset ) {
				if ( ! empty( $asset['browser_download_url'] ) && '.zip' === substr( $asset['browser_download_url'], -4 ) ) {
					$package = $token && ! empty( $asset['url'] ) ? $asset['url'] : $asset['browser_download_url'];
					break;
				}
			}
		}

		if ( ! $package && ! empty( $body['zipball_url'] ) ) {
			$package = $body['zipball_url'];
		}

		return array(
			'version'      => ltrim( (string) $body['tag_name'], 'vV' ),
			'package'      => $package,
			'url'          => ! empty( $body['html_url'] ) ? $body['html_url'] : 'https://github.com/' . $repo,
			'changelog'    => ! empty( $body['body'] ) ? wp_kses_post( $body['body'] ) : '',
			'last_updated' => ! empty( $body['published_at'] ) ? gmdate( 'Y-m-d H:i:s', strtotime( $body['published_at'] ) ) : '',
			'tested'       => '',
			'requires'     => '',
			'requires_php' => '',
		);
	}

	/**
	 * Oma serveris olev JSON-manifest.
	 *
	 * @return array|null
	 */
	private static function from_json() {
		$url = trim( (string) get_option( 'wmd_update_json', '' ) );

		if ( ! $url || ! wp_http_validate_url( $url ) ) {
			return null;
		}

		$response = wp_remote_get(
			$url,
			array(
				'timeout' => 15,
				'headers' => array( 'Accept' => 'application/json' ),
			)
		);

		if ( is_wp_error( $response ) || 200 !== (int) wp_remote_retrieve_response_code( $response ) ) {
			return null;
		}

		$body = json_decode( wp_remote_retrieve_body( $response ), true );

		if ( ! is_array( $body ) || empty( $body['version'] ) ) {
			return null;
		}

		return array(
			'version'      => (string) $body['version'],
			'package'      => ! empty( $body['download_url'] ) ? esc_url_raw( $body['download_url'] ) : '',
			'url'          => ! empty( $body['homepage'] ) ? esc_url_raw( $body['homepage'] ) : '',
			'changelog'    => isset( $body['sections']['changelog'] ) ? wp_kses_post( $body['sections']['changelog'] ) : '',
			'last_updated' => ! empty( $body['last_updated'] ) ? sanitize_text_field( $body['last_updated'] ) : '',
			'tested'       => ! empty( $body['tested'] ) ? sanitize_text_field( $body['tested'] ) : '',
			'requires'     => ! empty( $body['requires'] ) ? sanitize_text_field( $body['requires'] ) : '',
			'requires_php' => ! empty( $body['requires_php'] ) ? sanitize_text_field( $body['requires_php'] ) : '',
		);
	}

	/**
	 * Uuenduskirje WordPressi jaoks.
	 *
	 * @param array $info Kaugallika info.
	 * @return object
	 */
	protected static function item( $info ) {
		$file = self::basename();

		return (object) array(
			'id'            => $file,
			'slug'          => self::slug(),
			'plugin'        => $file,
			'new_version'   => $info['version'],
			'url'           => $info['url'],
			'package'       => $info['package'],
			'tested'        => $info['tested'],
			'requires_php'  => $info['requires_php'],
			'icons'         => array(),
			'banners'       => array(),
			'compatibility' => new stdClass(),
		);
	}

	/**
	 * Paneb uuenduse WordPressi uuenduste nimekirja.
	 *
	 * @param mixed $transient Uuenduste transient.
	 * @return mixed
	 */
	public static function inject( $transient ) {
		if ( ! is_object( $transient ) ) {
			return $transient;
		}

		$info = self::remote();
		if ( ! $info ) {
			return $transient;
		}

		$file = self::basename();
		$item = self::item( $info );

		if ( version_compare( $info['version'], WMD_VERSION, '>' ) ) {
			$transient->response[ $file ] = $item;
			unset( $transient->no_update[ $file ] );
		} else {
			$transient->no_update[ $file ] = $item;
		}

		return $transient;
	}

	/**
	 * Näitab WordPressile meie viimast teadaolevat seisu uuenduste nimekirja
	 * lugemisel.
	 *
	 * Kasutab ainult vahemälus olevat infot ega tee kunagi välispäringut. Kui
	 * nimekirjas on meie kohta vana kirje (versioon, mis on juba paigaldatud),
	 * võtab selle välja — nii ei jää pärast uuendamist valeteadet rippuma.
	 *
	 * @param mixed $value Uuenduste nimekiri.
	 * @return mixed
	 */
	public static function reflect( $value ) {
		if ( ! is_object( $value ) ) {
			return $value;
		}

		$file = self::basename();

		if ( isset( $value->response ) && is_array( $value->response ) && isset( $value->response[ $file ] ) ) {
			$listed = $value->response[ $file ];
			$listed = is_object( $listed ) && ! empty( $listed->new_version ) ? (string) $listed->new_version : '';

			if ( '' === $listed || version_compare( $listed, WMD_VERSION, '<=' ) ) {
				unset( $value->response[ $file ] );
			}
		}

		if ( 'off' === self::source() ) {
			return $value;
		}

		$info = get_transient( self::TRANSIENT );

		if ( ! is_array( $info ) || empty( $info['version'] ) || empty( $info['package'] ) ) {
			return $value;
		}

		if ( version_compare( $info['version'], WMD_VERSION, '>' ) ) {
			if ( ! isset( $value->response ) || ! is_array( $value->response ) ) {
				$value->response = array();
			}

			$value->response[ $file ] = self::item( $info );

			if ( isset( $value->no_update ) && is_array( $value->no_update ) ) {
				unset( $value->no_update[ $file ] );
			}
		}

		return $value;
	}

	/**
	 * „Vaata üksikasju" aken.
	 *
	 * @param mixed  $result Senine tulemus.
	 * @param string $action Toiming.
	 * @param object $args   Argumendid.
	 * @return mixed
	 */
	public static function details( $result, $action, $args ) {
		if ( 'plugin_information' !== $action || empty( $args->slug ) || self::slug() !== $args->slug ) {
			return $result;
		}

		$info = self::remote();
		if ( ! $info ) {
			return $result;
		}

		$data = get_plugin_data( WMD_FILE, false, false );

		return (object) array(
			'name'          => $data['Name'],
			'slug'          => self::slug(),
			'version'       => $info['version'],
			'author'        => $data['Author'],
			'homepage'      => $info['url'],
			'requires'      => $info['requires'],
			'tested'        => $info['tested'],
			'requires_php'  => $info['requires_php'],
			'last_updated'  => $info['last_updated'],
			'download_link' => $info['package'],
			'sections'      => array(
				'description' => wpautop( $data['Description'] ),
				'changelog'   => $info['changelog'] ? wpautop( $info['changelog'] ) : esc_html__( 'No changelog was provided.', 'wonom-meilidisainer' ),
			),
		);
	}

	/**
	 * GitHubi ZIP pakib kausta nimega repo-tag. WordPress ootab õiget kaustanime,
	 * muidu tekib plugin teise nime alla ja vana jääb alles.
	 *
	 * @param string      $source        Lahtipakitud kaust.
	 * @param string      $remote_source Ajutine ülemkaust.
	 * @param WP_Upgrader $upgrader      Paigaldaja.
	 * @param array       $args          Argumendid.
	 * @return string|WP_Error
	 */
	public static function fix_folder( $source, $remote_source, $upgrader, $args = array() ) {
		global $wp_filesystem;

		if ( empty( $args['plugin'] ) || self::basename() !== $args['plugin'] ) {
			return $source;
		}

		if ( ! $wp_filesystem ) {
			return $source;
		}

		$desired = trailingslashit( $remote_source ) . self::slug();

		if ( untrailingslashit( $source ) === untrailingslashit( $desired ) ) {
			return $source;
		}

		if ( $wp_filesystem->move( $source, $desired, true ) ) {
			return trailingslashit( $desired );
		}

		return new WP_Error(
			'wmd_rename_failed',
			__( 'Renaming the update folder failed.', 'wonom-meilidisainer' )
		);
	}

	/**
	 * Kas see URL on meie uuenduspakett.
	 *
	 * @param string $url URL.
	 * @return bool
	 */
	private static function is_package_url( $url ) {
		$info = get_transient( self::TRANSIENT );

		if ( is_array( $info ) && ! empty( $info['package'] ) && $url === $info['package'] ) {
			return true;
		}

		$repo = trim( (string) get_option( 'wmd_update_repo', '' ), " \t\n\r/" );

		if ( '' === $repo || 'github' !== self::source() ) {
			return false;
		}

		return false !== strpos( $url, '/' . $repo . '/releases/download/' )
			|| false !== strpos( $url, '/repos/' . $repo . '/zipball/' )
			|| (bool) preg_match( '#/repos/' . preg_quote( $repo, '#' ) . '/releases/assets/\d+#', $url );
	}

	/**
	 * Paketi allalaadimise ajapiir ja privaatse hoidla autentimine.
	 *
	 * @param array  $args Päringu argumendid.
	 * @param string $url  URL.
	 * @return array
	 */
	public static function auth_header( $args, $url ) {
		// WordPressi vaikimisi allalaadimisaeg on 300 sekundit. Cloudflare'i
		// taga oleval saidil katkeb päring 100 sekundi peal ja kasutaja näeb
		// 524-lehte, mitte veateadet. Parem kukkuda varem ja öelda, miks.
		if ( self::is_package_url( $url ) ) {
			$args['timeout'] = 45;
		}

		$token = self::token();

		if ( ! $token || 'github' !== self::source() ) {
			return $args;
		}

		if ( false === strpos( $url, 'api.github.com' ) ) {
			return $args;
		}

		// Ainult oma hoidla päringutele. Ilma selleta saaks iga teine plugin,
		// mis GitHubi API-t kasutab, selle saidi isikliku võtme kaasa.
		// Lõpu kaldkriips on vajalik: ilma selleta sobiks ka hoidla, mille nimi
		// algab samamoodi (omanik/nimi-teine).
		$repo = trim( (string) get_option( 'wmd_update_repo', '' ), " \t\n\r/" );

		if ( '' === $repo || false === strpos( $url, '/repos/' . $repo . '/' ) ) {
			return $args;
		}

		$args['headers'] = isset( $args['headers'] ) && is_array( $args['headers'] ) ? $args['headers'] : array();

		$args['headers']['Authorization'] = 'Bearer ' . $token;
		$args['headers']['User-Agent']    = 'wonom-meilidisainer';

		// Väljalaske faili päring vajab binaarvastust, mitte JSON-i.
		if ( preg_match( '#/releases/assets/\d+#', $url ) ) {
			$args['headers']['Accept'] = 'application/octet-stream';
		}

		return $args;
	}

	/**
	 * Pärast uuendust unustame vahemälu.
	 *
	 * @param WP_Upgrader $upgrader Paigaldaja.
	 * @param array       $data     Andmed.
	 */
	public static function flush( $upgrader, $data ) {
		if ( ! is_array( $data ) || empty( $data['type'] ) || 'plugin' !== $data['type'] ) {
			return;
		}

		delete_transient( self::TRANSIENT );
	}

	/**
	 * Paigaldab uue versiooni kohapeal, ilma Pluginad-lehele minemata.
	 *
	 * Sama teed käib WordPressi enda „Uuenda kohe" nupp: laeb paketi alla,
	 * pakib lahti, vahetab kausta ja aktiveerib plugina uuesti.
	 *
	 * @return array|WP_Error
	 */
	public static function update_now() {
		if ( ! current_user_can( 'update_plugins' ) ) {
			return new WP_Error( 'wmd_forbidden', __( 'You do not have permission to update plugins.', 'wonom-meilidisainer' ) );
		}

		$info = self::remote( true );

		if ( ! $info ) {
			return new WP_Error( 'wmd_no_source', __( 'The update source did not respond.', 'wonom-meilidisainer' ) );
		}

		if ( ! version_compare( $info['version'], WMD_VERSION, '>' ) ) {
			return array(
				'updated' => false,
				'version' => WMD_VERSION,
				'message' => __( 'There is no newer version.', 'wonom-meilidisainer' ),
			);
		}

		require_once ABSPATH . 'wp-admin/includes/file.php';
		require_once ABSPATH . 'wp-admin/includes/misc.php';
		require_once ABSPATH . 'wp-admin/includes/plugin.php';
		require_once ABSPATH . 'wp-admin/includes/class-wp-upgrader.php';

		$file = self::basename();
		$item = self::item( $info );

		// Uuendaja loeb paketi asukoha „update_plugins" transientist. Varem
		// kustutasime selle ja kutsusime wp_update_plugins() — see aga paneb
		// tööle kõigi teiste pluginate uuendajad ja saadab api.wordpress.org-i
		// terve saidi plugina- ja teemanimekirja. Suures poes läks see nii
		// pikale, et Cloudflare lõi päringu 100 sekundi peal katki (HTTP 524).
		// Nüüd anname uuendajale ainult oma kirje ja ainult lugemise ajaks —
		// midagi ei kirjutata ja kellegi teise uuendaja tööle ei lähe.
		$stage = static function ( $value ) use ( $file, $item ) {
			if ( ! is_object( $value ) ) {
				$value = new stdClass();
			}

			if ( ! isset( $value->response ) || ! is_array( $value->response ) ) {
				$value->response = array();
			}

			if ( ! isset( $value->checked ) || ! is_array( $value->checked ) ) {
				$value->checked = array();
			}

			if ( empty( $value->last_checked ) ) {
				$value->last_checked = time();
			}

			$value->checked[ $file ]  = WMD_VERSION;
			$value->response[ $file ] = $item;

			if ( isset( $value->no_update ) && is_array( $value->no_update ) ) {
				unset( $value->no_update[ $file ] );
			}

			return $value;
		};

		$skin    = new Automatic_Upgrader_Skin();
		$upgrade = new Plugin_Upgrader( $skin );

		$was_active = is_plugin_active( $file );

		add_filter( 'site_transient_update_plugins', $stage, 100 );

		try {
			// clear_update_cache = false: muidu kustutab WordPress pärast paigaldust
			// kogu uuenduste nimekirja ja järgmine admin-päring kontrollib kõiki
			// pluginaid uuesti. Meie kirje hoiab õigena reflect().
			$result = $upgrade->upgrade( $file, array( 'clear_update_cache' => false ) );
		} finally {
			// Filter ei tohi jääda rippuma ka siis, kui paigaldus viskab vea —
			// muidu paistaks uuendus igal järgmisel lehel olemasolevana.
			remove_filter( 'site_transient_update_plugins', $stage, 100 );
		}

		$log = array_filter( (array) $skin->get_upgrade_messages() );

		if ( is_wp_error( $result ) ) {
			return $result;
		}

		if ( is_wp_error( $skin->result ) ) {
			return $skin->result;
		}

		if ( false === $result ) {
			return new WP_Error(
				'wmd_upgrade_failed',
				__( 'The update failed. Check file permissions or install the ZIP by hand.', 'wonom-meilidisainer' ),
				$log
			);
		}

		// Uuendaja lülitab plugina uuenduse ajaks välja.
		if ( $was_active && ! is_plugin_active( $file ) ) {
			activate_plugin( $file );
		}

		delete_transient( self::TRANSIENT );

		return array(
			'updated' => true,
			'version' => $info['version'],
			'log'     => array_map( 'wp_strip_all_tags', $log ),
			'message' => sprintf(
				/* translators: %s: versiooninumber. */
				__( 'Installed version %s.', 'wonom-meilidisainer' ),
				$info['version']
			),
		);
	}

	/**
	 * Käsitsi kontroll kujundajast.
	 *
	 * @return array
	 */
	public static function check_now() {
		// Kontrollime ainult selle plugina allikat. WordPressi üldist uuenduste
		// nimekirja ei kustuta: see sunniks järgmise admin-päringu kontrollima
		// kõiki pluginaid ja teemasid. Tulemuse viib nimekirja reflect().
		delete_transient( self::TRANSIENT );

		$info = self::remote( true );

		return array(
			'current' => WMD_VERSION,
			'remote'  => $info ? $info['version'] : '',
			'newer'   => $info ? version_compare( $info['version'], WMD_VERSION, '>' ) : false,
			'url'     => $info ? $info['url'] : '',
		);
	}
}
