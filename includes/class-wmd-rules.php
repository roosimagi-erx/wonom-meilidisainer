<?php
/**
 * Saatmise reeglid: millal WooCommerce'i kirja kliendile ei saadeta.
 *
 * @package Wonom_Meilidisainer
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Kiri „Tellimus täidetud" ja tarneviis.
 *
 * Kui klient tuleb kaubale ise järele, märgib pood tellimuse täidetuks siis,
 * kui pakk on koos. Standardkiri „Tellimus täidetud" ütleks talle, et pakk on
 * teel, ja see ei ole tõsi — järeletulemise kiri saadetakse eraldi. Seadetes
 * saab valida tarneviisid, mille puhul seda üht kirja ei saadeta.
 *
 * Takistatakse ainult kirja saatmist: tellimuse olek ja kõik, mis oleku
 * muutusega kaasas käib (laoseis, arved, teised pluginad), jääb puutumata.
 * Vaikimisi ei ole ühtegi tarneviisi valitud ja miski ei muutu.
 */
class WMD_Rules {

	/**
	 * Valitud tarneviisid on eraldi seades, mitte kujunduses: kujunduse
	 * import teisest poest ei tohi kirjade saatmist muuta.
	 */
	const OPTION = 'wmd_skip_completed_methods';

	/**
	 * Tellimused, millele märkus on selle päringu jooksul juba lisatud.
	 *
	 * @var array<int,bool>
	 */
	protected static $noted = array();

	/**
	 * Haagid.
	 */
	public static function init() {
		// Hiline prioriteet: kui kiri on WooCommerce'i seadetes väljas või mõni
		// teine plugin on selle juba keelanud, ei ole meil midagi teha ega
		// tellimusele midagi märkida.
		add_filter( 'woocommerce_email_enabled_customer_completed_order', array( __CLASS__, 'completed_enabled' ), 999, 3 );
	}

	/**
	 * Tarneviisi liik ühtsel kujul.
	 *
	 * Vanematel tellimustel on tarnerea viisis kaasas ka tsooni eksemplar
	 * („local_pickup:3"); liik on kooloni ees.
	 *
	 * @param mixed $id Tarneviisi id.
	 * @return string
	 */
	public static function method_type( $id ) {
		if ( ! is_scalar( $id ) ) {
			return '';
		}

		$id = strtolower( trim( (string) $id ) );
		$at = strpos( $id, ':' );

		if ( false !== $at ) {
			$id = substr( $id, 0, $at );
		}

		// Tundmatu kujuga väärtust ei arvata ära: see ei ole tarneviisi liik.
		return preg_match( '/^[a-z0-9_\-]+$/', $id ) ? $id : '';
	}

	/**
	 * Puhastab tarneviiside loendi.
	 *
	 * @param mixed $ids Loend.
	 * @return string[]
	 */
	public static function clean_ids( $ids ) {
		$out = array();

		foreach ( (array) $ids as $id ) {
			$id = self::method_type( $id );

			if ( '' !== $id ) {
				$out[ $id ] = $id;
			}
		}

		return array_values( $out );
	}

	/**
	 * Tarneviisid, mille puhul „Tellimus täidetud" kirja ei saadeta.
	 *
	 * @return string[] Tühi loend tähendab, et reegel on väljas.
	 */
	public static function skip_methods() {
		return self::clean_ids( get_option( self::OPTION, array() ) );
	}

	/**
	 * Salvestab valiku.
	 *
	 * @param mixed $ids Valitud tarneviisid.
	 * @return string[] Salvestatud loend.
	 */
	public static function save( $ids ) {
		// Seda loetakse ainult kirja saatmise hetkel ja kujundajas, seega ei
		// ole vaja seda iga lehega kaasa laadida.
		update_option( self::OPTION, self::clean_ids( $ids ), false );

		return self::skip_methods();
	}

	/**
	 * Tellimuse tarneread: viisi liik ja nimi.
	 *
	 * @param mixed $order Tellimus.
	 * @return array<int,array{id:string,title:string}>
	 */
	public static function order_lines( $order ) {
		$out = array();

		if ( ! is_object( $order ) || ! is_callable( array( $order, 'get_items' ) ) ) {
			return $out;
		}

		foreach ( (array) $order->get_items( 'shipping' ) as $item ) {
			$id    = '';
			$title = '';

			if ( is_object( $item ) ) {
				if ( is_callable( array( $item, 'get_method_id' ) ) ) {
					$id = self::method_type( $item->get_method_id() );
				}

				if ( is_callable( array( $item, 'get_method_title' ) ) ) {
					$title = trim( wp_strip_all_tags( (string) $item->get_method_title() ) );
				}
			}

			$out[] = array(
				'id'    => $id,
				'title' => $title,
			);
		}

		return $out;
	}

	/**
	 * Kas kõik tarneread on valitud viisiga.
	 *
	 * Tarnereata tellimus (näiteks ainult kinkekaart) ei sobi kunagi. Ei sobi
	 * ka rida, mille viisi me ei tea — kahtluse korral läheb kiri välja.
	 *
	 * @param array    $lines    order_lines() tulemus.
	 * @param string[] $selected Valitud tarneviisid.
	 * @return bool
	 */
	public static function all_lines_match( $lines, $selected ) {
		if ( empty( $lines ) || empty( $selected ) ) {
			return false;
		}

		foreach ( $lines as $line ) {
			$id = isset( $line['id'] ) ? (string) $line['id'] : '';

			if ( '' === $id || ! in_array( $id, $selected, true ) ) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Kas sellele tellimusele jääb „Tellimus täidetud" kiri saatmata.
	 *
	 * @param mixed $order Tellimus.
	 * @return bool
	 */
	public static function skips_completed( $order ) {
		if ( ! is_a( $order, 'WC_Order' ) ) {
			return false;
		}

		// Peakraan: välja lülitatud plugin ei muuda ühtegi kirja.
		if ( ! get_option( 'wmd_enabled', 1 ) ) {
			return false;
		}

		$selected = self::skip_methods();

		if ( empty( $selected ) ) {
			return false;
		}

		$skip = self::all_lines_match( self::order_lines( $order ), $selected );

		/**
		 * Viimane sõna: kas „Tellimus täidetud" kiri jääb sellele tellimusele
		 * saatmata.
		 *
		 * @param bool     $skip  Reegli otsus.
		 * @param WC_Order $order Tellimus.
		 */
		return (bool) apply_filters( 'wmd_skip_completed_email', $skip, $order );
	}

	/**
	 * WooCommerce küsib, kas „Tellimus täidetud" kiri on sisse lülitatud.
	 *
	 * @param bool  $enabled Senine vastus.
	 * @param mixed $object  Tellimus, mille kohta kiri käib.
	 * @param mixed $email   Meil.
	 * @return bool
	 */
	public static function completed_enabled( $enabled, $object = null, $email = null ) {
		if ( ! $enabled ) {
			return $enabled;
		}

		try {
			// Kujundaja eelvaade ja testmeil ei ole päris kiri: need peavad
			// näitama kujundust iga tellimusega.
			if ( WMD_Emails::forced() ) {
				return $enabled;
			}

			if ( ! self::skips_completed( $object ) ) {
				return $enabled;
			}
		} catch ( Throwable $e ) {
			// Turvavõrk: vea korral läheb kiri välja nagu enne.
			self::log( 'Rule for the "Order completed" email failed, the email is sent as usual. ' . get_class( $e ) . ': ' . $e->getMessage() );

			return $enabled;
		}

		try {
			self::note( $object );
		} catch ( Throwable $e ) {
			// Märkus on abiks, mitte eeldus: kiri jääb ikka saatmata.
			self::log( 'Order note about the skipped "Order completed" email could not be added. ' . get_class( $e ) . ': ' . $e->getMessage() );
		}

		return false;
	}

	/**
	 * Jätab tellimusele märkuse, miks kiri välja ei läinud.
	 *
	 * @param WC_Order $order Tellimus.
	 */
	protected static function note( $order ) {
		if ( ! is_callable( array( $order, 'add_order_note' ) ) ) {
			return;
		}

		$id = is_callable( array( $order, 'get_id' ) ) ? (int) $order->get_id() : 0;

		// WooCommerce võib sama kirja kohta ühe päringu jooksul mitu korda
		// küsida; märkus peab jääma üks.
		if ( isset( self::$noted[ $id ] ) ) {
			return;
		}

		self::$noted[ $id ] = true;

		$titles = array();

		foreach ( self::order_lines( $order ) as $line ) {
			$titles[] = '' !== $line['title'] ? $line['title'] : $line['id'];
		}

		$titles = implode( ', ', array_values( array_unique( $titles ) ) );

		// Märkust loeb poe töötaja, seega kirjutame selle poe põhikeeles — ka
		// siis, kui tellimus ja selle kirjad on muus keeles.
		$switched = self::switch_to_shop_locale();

		try {
			$order->add_order_note(
				sprintf(
					/* translators: %s: shipping method name. */
					__( 'Wonom Email Designer: the "Order completed" email was not sent because of the shipping method (%s).', 'wonom-meilidisainer' ),
					$titles
				)
			);
		} finally {
			if ( $switched && function_exists( 'restore_previous_locale' ) ) {
				restore_previous_locale();
			}
		}
	}

	/**
	 * Lülitab korraks poe põhikeele lokaadile.
	 *
	 * @return bool Kas lokaat vahetus (siis tuleb see pärast tagasi panna).
	 */
	protected static function switch_to_shop_locale() {
		if ( ! function_exists( 'switch_to_locale' ) ) {
			return false;
		}

		$locale = (string) wmd_locale_for( wmd_default_language() );

		if ( '' === $locale || $locale === determine_locale() ) {
			return false;
		}

		return (bool) switch_to_locale( $locale );
	}

	/**
	 * Poe tarneviisid liigi järgi, kujundaja valiku jaoks.
	 *
	 * @return array<int,array{id:string,label:string}>
	 */
	public static function method_choices() {
		$out = array();

		try {
			$shipping = ( function_exists( 'WC' ) && is_callable( array( WC(), 'shipping' ) ) ) ? WC()->shipping() : null;

			if ( $shipping && is_callable( array( $shipping, 'get_shipping_methods' ) ) ) {
				foreach ( (array) $shipping->get_shipping_methods() as $method ) {
					if ( ! is_object( $method ) || empty( $method->id ) ) {
						continue;
					}

					$id = self::method_type( $method->id );

					if ( '' === $id ) {
						continue;
					}

					$title = '';

					if ( is_callable( array( $method, 'get_method_title' ) ) ) {
						$title = $method->get_method_title();
					} elseif ( isset( $method->method_title ) ) {
						$title = $method->method_title;
					}

					$out[ $id ] = trim( wp_strip_all_tags( (string) $title ) );
				}
			}
		} catch ( Throwable $e ) {
			// Ilma poe nimekirjata jäävad alles allpool lisatavad viisid.
			$out = array();
		}

		// Ise järele tulemine on alati valikus. Alles jääb ka juba valitud
		// viis, mida poes enam ei ole — muidu ei saaks seda maha võtta.
		foreach ( array_merge( array( 'local_pickup' ), self::skip_methods() ) as $id ) {
			if ( ! isset( $out[ $id ] ) ) {
				$out[ $id ] = '';
			}
		}

		$list = array();

		foreach ( $out as $id => $title ) {
			$list[] = array(
				'id'    => (string) $id,
				'label' => '' !== $title ? $title : (string) $id,
			);
		}

		return $list;
	}

	/**
	 * Andmed kujundajale.
	 *
	 * @return array
	 */
	public static function for_js() {
		return array(
			'skipCompleted' => self::skip_methods(),
			'methods'       => self::method_choices(),
		);
	}

	/**
	 * Kirjutab vea WooCommerce'i logisse (allikas „wonom-meilidisainer").
	 *
	 * @param string $message Teade.
	 */
	protected static function log( $message ) {
		try {
			if ( function_exists( 'wc_get_logger' ) ) {
				wc_get_logger()->error( $message, array( 'source' => 'wonom-meilidisainer' ) );
			}
		} catch ( Throwable $ignored ) {
			// Logimine ei tohi kirja saatmist katkestada.
			unset( $ignored );
		}
	}
}
