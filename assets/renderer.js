/**
 * Meili renderdaja brauseris. Peegeldab includes/class-wmd-render.php loogikat,
 * et kujundajas oleks eelvaade kohene. Päris meili renderdab alati PHP.
 */
( function ( global ) {
	'use strict';

	// Tõlked tulevad WordPressilt. Kui wp.i18n mingil põhjusel puudub (nt demo),
	// jääb alles lähtetekst — see on inglise keeles ja loetav.
	var __ = ( global.wp && global.wp.i18n && global.wp.i18n.__ ) || function ( text ) {
		return text;
	};

	// Makseviiside juhised. Plokk vajab neid, aga plokini kujundust ei anta,
	// seega hoiame neid siin ja full() värskendab iga renderdusega.
	var design_payments = {};

	// Plugina assets-kausta aadress, et ikoonipildid leiaksid tee eelvaatesse.
	var assetsUrl = '';

	// Teiste pluginate plokkide renderdajad (WMDRender.registerBlock). PHP pool
	// on filter wmd_render_block; mõlemad peavad tegema sama HTML-i.
	var extRenderers = {};

	// Plokkide vaikeväärtused tüübi kaupa. Vanas kujunduses salvestatud plokil
	// võivad uued väljad puududa; ilma vaikeväärtuseta tuleks kanvasele
	// „undefined". Kujundaja annab need full() kaudu kaasa.
	var blockDefaults = {};

	function esc( str ) {
		return String( str == null ? '' : str )
			.replace( /&/g, '&amp;' )
			.replace( /</g, '&lt;' )
			.replace( />/g, '&gt;' )
			.replace( /"/g, '&quot;' );
	}

	function escAttr( str ) {
		return esc( str ).replace( /'/g, '&#039;' );
	}

	function style( rules ) {
		var out = '';
		Object.keys( rules ).forEach( function ( key ) {
			var value = rules[ key ];
			if ( value === '' || value === null || value === undefined ) {
				return;
			}
			out += key + ':' + value + ';';
		} );
		return out;
	}

	function tags( text, ctx ) {
		text = String( text == null ? '' : text );

		if ( text.indexOf( '{{' ) === -1 ) {
			return text;
		}

		return text.replace( /\{\{\s*([a-z0-9_:\-]+)\s*\}\}/gi, function ( m, key ) {
			// {{meta:võti}} loeb tellimuse välja. Võti on tõstutundlik, seega
			// väiketäheliseks teeme ainult tavalised märgendid.
			if ( key.toLowerCase().indexOf( 'meta:' ) === 0 ) {
				var metaKey = key.slice( 5 ).trim();
				var fields = ( ctx && ctx.__fields ) || [];

				for ( var i = 0; i < fields.length; i++ ) {
					if ( fields[ i ].key === metaKey ) {
						return String( fields[ i ].sample );
					}
				}

				return '';
			}

			var k = key.toLowerCase();

			return ( ctx && typeof ctx[ k ] !== 'object' && ctx[ k ] !== undefined ) ? String( ctx[ k ] ) : '';
		} );
	}

	function linkify( html, brand ) {
		return String( html || '' ).replace(
			/<a(?![^>]*style=)/gi,
			'<a style="color:' + escAttr( brand.accent ) + ';text-decoration:underline;"'
		);
	}

	function num( value, fallback ) {
		var n = parseInt( value, 10 );
		return isNaN( n ) ? fallback : n;
	}

	/**
	 * Pildid kõrvuti — sama loogika, mis PHP-poolel WMD_Render::cards_table.
	 *
	 * @param {Object}  p           Ploki seaded.
	 * @param {Object}  ctx         Märgendite kontekst.
	 * @param {Object}  brand       Bränd.
	 * @param {boolean} placeholder Kas näidata täitmata kohti.
	 * @return {string} HTML või tühi string.
	 */
	function cardsTable( p, ctx, brand, placeholder ) {
		var items = Array.isArray( p.items ) ? p.items : [];
		var cols = Math.max( 2, Math.min( 4, num( p.cols, 4 ) ) );
		var gap = num( p.gap, 10 );
		var rad = num( p.radius, 0 );
		var size = num( p.size, 0 ) || num( brand.base_size, 15 );
		var color = p.color || brand.text_color;
		var deco = p.underline ? 'underline' : 'none';
		var font = brand.font_family;

		var rows = [];

		items.forEach( function ( item ) {
			var image = String( tags( item.image || '', ctx ) ).trim();
			var label = String( tags( item.label || '', ctx ) ).trim();
			var link = String( tags( item.link || '', ctx ) ).trim();

			if ( ! image && ! label && ! placeholder ) {
				return;
			}

			rows.push( { image: image, label: label, link: link } );
		} );

		if ( ! rows.length ) {
			return '';
		}

		var inner = Math.max( 240, num( brand.width, 600 ) - ( 2 * num( brand.pad_x, 28 ) ) );
		var cell = Math.floor( ( inner - ( gap * cols ) ) / cols );
		var pct = Math.round( ( 100 / cols ) * 10000 ) / 10000;

		// Sama kuvasuhtetabel mis PHP-poolel (wmd_card_ratios). Kanvasel lõikab
		// pildi object-fit; päris kirjas on pilt juba serveris valmis lõigatud.
		var shapes = { square: [ 400, 400 ], portrait: [ 400, 533 ], landscape: [ 400, 300 ] };
		var ratio = p.ratio || 'square';
		var cellH = shapes[ ratio ] ? Math.round( cell * ( shapes[ ratio ][ 1 ] / shapes[ ratio ][ 0 ] ) ) : 0;

		var html = '';
		var first = true;

		for ( var start = 0; start < rows.length; start += cols ) {
			var chunk = rows.slice( start, start + cols );
			var cells = '';
			var top = first ? '' : 'padding-top:' + gap + 'px;';

			for ( var i = 0; i < cols; i++ ) {
				var card = chunk[ i ] || null;

				// Ühesugune polster igal lahtril, muidu jääksid ääremised pildid
				// laiemaks ja rida ei oleks ühtlane.
				var pad = 'padding-left:' + Math.round( gap / 2 ) + 'px;padding-right:' + Math.round( gap / 2 ) + 'px;';
				var tdStyle = 'width:' + pct + '%;vertical-align:top;text-align:center;' + top + pad;

				if ( ! card ) {
					cells += '<td class="wmd-cardcell" style="' + escAttr( tdStyle ) + '">&nbsp;</td>';
					continue;
				}

				var inside = '';

				if ( card.image ) {
					var imgStyle = {
						width: '100%',
						'max-width': cell + 'px',
						display: 'block',
						border: '0',
						'border-radius': rad + 'px',
						margin: '0 auto',
					};

					if ( cellH > 0 ) {
						imgStyle.height = cellH + 'px';
						imgStyle[ 'object-fit' ] = 'cover';
					} else {
						imgStyle.height = 'auto';
					}

					inside += '<img src="' + escAttr( card.image ) + '" alt="' + escAttr( card.label ) + '" width="' + cell + '"' +
						( cellH > 0 ? ' height="' + cellH + '"' : '' ) +
						' style="' + escAttr( style( imgStyle ) ) + '" />';
				} else if ( placeholder ) {
					inside += '<div style="height:' + ( cellH > 0 ? cellH : Math.round( cell * 0.75 ) ) + 'px;background:' +
						escAttr( brand.border_color ) + ';border-radius:' + rad + 'px;opacity:.35;"></div>';
				}

				if ( card.label ) {
					inside += '<div style="' + escAttr( style( {
						'font-family': font,
						'font-size': size + 'px',
						'line-height': '1.4',
						color: color,
						'padding-top': '8px',
					} ) ) + '">' + esc( card.label ) + '</div>';
				} else if ( placeholder ) {
					inside += '<div style="font-family:' + escAttr( font ) + ';font-size:' + size + 'px;padding-top:8px;color:' +
						escAttr( brand.muted_color ) + ';">' + __( 'Name', 'wonom-meilidisainer' ) + '</div>';
				}

				if ( card.link ) {
					inside = '<a href="' + escAttr( card.link ) + '" target="_blank" rel="noopener" style="' + escAttr( style( {
						color: color,
						'text-decoration': deco,
						display: 'block',
					} ) ) + '">' + inside + '</a>';
				}

				cells += '<td class="wmd-cardcell" style="' + escAttr( tdStyle ) + '">' + inside + '</td>';
			}

			html += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="wmd-cards"' +
				' style="width:100%;border-collapse:collapse;table-layout:fixed;"><tr>' + cells + '</tr></table>';

			first = false;
		}

		return html;
	}

	function headingSizes( brand ) {
		var h = num( brand.heading_size, 26 );
		return {
			lg: h,
			md: Math.max( 17, Math.round( h * 0.72 ) ),
			sm: Math.max( 14, Math.round( h * 0.58 ) ),
		};
	}

	/**
	 * Kas plokk on selle tellimuse puhul nähtav. Sama loogika on PHP pool.
	 * Kui makseviis on teadmata, näitame ploki ära.
	 */
	function visible( b, ctx ) {
		var pay = b.cond && b.cond.pay ? b.cond.pay : [];

		if ( ! pay.length ) {
			return true;
		}

		var current = ctx && ctx.__payment ? ctx.__payment : '';

		return current ? pay.indexOf( current ) !== -1 : true;
	}

	/**
	 * WooCommerce'i osa serverilt, kui see on juba käes.
	 */
	function wooPart( ctx, key ) {
		return ( ctx && ctx.__parts && ctx.__parts[ key ] ) ? ctx.__parts[ key ] : '';
	}

	/**
	 * Tellimuse välja väärtus serverilt. Tagastab null, kui välju veel ei tea —
	 * siis näitab plokk näidist, mitte tühja.
	 */
	/**
	 * Koorib märgendi kuju maha: {{meta:võti}} või meta:võti -> võti.
	 * Peegeldab wmd_meta_key() PHP pool.
	 */
	function metaKey( key ) {
		key = String( key || '' ).trim();

		var m = key.match( /^\{\{\s*(?:meta:)?(.+?)\s*\}\}$/ );

		if ( m ) {
			key = m[ 1 ].trim();
		}

		if ( key.toLowerCase().indexOf( 'meta:' ) === 0 ) {
			key = key.slice( 5 ).trim();
		}

		return key;
	}

	function orderField( ctx, rawKey ) {
		var key = metaKey( rawKey );

		if ( ! ctx || ! ctx.__fields || ! key ) {
			return null;
		}

		for ( var i = 0; i < ctx.__fields.length; i++ ) {
			if ( ctx.__fields[ i ].key === key ) {
				return ctx.__fields[ i ].sample;
			}
		}

		return '';
	}

	function block( b, brand, ctx, defaultColor ) {
		if ( ! visible( b, ctx ) ) {
			return '';
		}

		var p = Object.assign( {}, blockDefaults[ b.type ] || {}, b.props || {} );
		var pad = num( p.pad, 12 );
		var font = brand.font_family;
		var cell = { padding: pad + 'px 0', 'font-family': font };
		var body = '';
		var sizes = headingSizes( brand );
		var color;
		var size;

		switch ( b.type ) {
			case 'heading':
				size = sizes[ p.size ] || sizes.md;
				color = p.color ? p.color : brand.heading_color;
				cell[ 'text-align' ] = p.align;
				body = '<div style="' + escAttr( style( {
					'font-family': font,
					'font-size': size + 'px',
					'line-height': '1.3',
					'font-weight': '700',
					color: color,
				} ) ) + '">' + esc( tags( p.text, ctx ) ) + '</div>';
				break;

			case 'text':
				size = num( p.size, 0 ) || num( brand.base_size, 15 );
				color = p.color ? p.color : ( defaultColor || brand.text_color );
				cell[ 'text-align' ] = p.align;
				body = '<div style="' + escAttr( style( {
					'font-family': font,
					'font-size': size + 'px',
					'line-height': '1.6',
					color: color,
				} ) ) + '">' + linkify( tags( p.html, ctx ), brand ) + '</div>';
				break;

			case 'button':
				var label = esc( tags( p.label, ctx ) );
				if ( ! label.trim() ) {
					return '';
				}
				var outline = p.style === 'outline';
				var btn = {
					display: p.full ? 'block' : 'inline-block',
					'font-family': font,
					'font-size': Math.max( 14, num( brand.base_size, 15 ) ) + 'px',
					'font-weight': '600',
					'line-height': '1',
					padding: '14px 26px',
					'border-radius': num( brand.btn_radius, 6 ) + 'px',
					'text-decoration': 'none',
					'background-color': outline ? 'transparent' : brand.btn_bg,
					color: outline ? brand.btn_bg : brand.btn_text,
					border: '2px solid ' + brand.btn_bg,
				};
				if ( p.full ) {
					btn[ 'text-align' ] = 'center';
				}
				cell[ 'text-align' ] = p.align;
				body = '<a href="' + escAttr( tags( p.url, ctx ) ) + '" style="' + escAttr( style( btn ) ) + '">' + label + '</a>';
				break;

			case 'image':
				var src = tags( p.url, ctx );
				if ( ! String( src ).trim() ) {
					return '';
				}
				var margin = p.align === 'center' ? '0 auto' : ( p.align === 'right' ? '0 0 0 auto' : '0' );
				var img = '<img src="' + escAttr( src ) + '" alt="' + escAttr( p.alt ) + '" width="' + num( p.width, 240 ) + '" style="' + escAttr( style( {
					width: num( p.width, 240 ) + 'px',
					'max-width': '100%',
					height: 'auto',
					display: 'block',
					border: '0',
					margin: margin,
				} ) ) + '" />';
				if ( String( p.link || '' ).trim() ) {
					img = '<a href="' + escAttr( tags( p.link, ctx ) ) + '">' + img + '</a>';
				}
				cell[ 'text-align' ] = p.align;
				body = img;
				break;

			case 'divider':
				color = p.color ? p.color : brand.border_color;
				body = '<div style="border-top:1px solid ' + escAttr( color ) + ';font-size:0;line-height:0;">&nbsp;</div>';
				break;

			case 'spacer':
				var h = num( p.height, 24 );
				cell = { padding: '0', height: h + 'px' };
				body = '<div style="height:' + h + 'px;font-size:0;line-height:0;">&nbsp;</div>';
				break;

			case 'columns':
				var col = style( {
					'font-family': font,
					'font-size': num( brand.base_size, 15 ) + 'px',
					'line-height': '1.6',
					color: defaultColor || brand.text_color,
					'vertical-align': 'top',
					width: '50%',
				} );
				body = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;"><tr>' +
					'<td class="wmd-col" style="' + escAttr( col + 'padding-right:10px;' ) + '">' + linkify( tags( p.left, ctx ), brand ) + '</td>' +
					'<td class="wmd-col" style="' + escAttr( col + 'padding-left:10px;' ) + '">' + linkify( tags( p.right, ctx ), brand ) + '</td>' +
					'</tr></table>';
				break;

			case 'cards':
				// Kujundajas näitame ka täitmata kohti, et plokk ei paistaks
				// kohe pärast lisamist katkisena. Päris kirja need ei jõua.
				body = cardsTable( p, ctx, brand, true );

				if ( ! body ) {
					return '';
				}
				break;

			case 'social':
				var nets = { facebook: 'Facebook', instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', linkedin: 'LinkedIn' };
				var iconSize = num( p.size, 28 );
				var gap = num( p.gap, 10 );
				var cells = '';

				Object.keys( nets ).forEach( function ( key ) {
					if ( ! p[ key ] ) {
						return;
					}
					cells += '<td style="padding:0 ' + Math.round( gap / 2 ) + 'px;">' +
						'<a href="' + escAttr( p[ key ] ) + '" style="display:block;text-decoration:none;">' +
						'<img src="' + escAttr( assetsUrl + 'social/' + key + '.png' ) + '" alt="' + escAttr( nets[ key ] ) + '" ' +
						'width="' + iconSize + '" height="' + iconSize + '" ' +
						'style="width:' + iconSize + 'px;height:' + iconSize + 'px;display:block;border:0;" /></a></td>';
				} );

				if ( ! cells ) {
					return '';
				}

				cell[ 'text-align' ] = 'center';
				body = '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto;"><tr>' + cells + '</tr></table>';
				break;

			case 'html':
				if ( ! String( p.code || '' ).trim() ) {
					return '';
				}
				body = tags( p.code, ctx );
				break;

			// WooCommerce'i osad: eelvaates näidis, päris meilis renderdab WooCommerce.
			// WooCommerce'i osad tulevad serverist päris tellimuse pealt; kuni
			// need käes pole, näitame näidist.
			case 'order_table':
				body = wooPart( ctx, 'order_table' ) || sampleOrderTable( brand );
				break;

			case 'order_details':
				body = detailsBlock( p, brand, ctx );
				if ( ! body ) {
					return '';
				}
				break;

			case 'addresses':
				body = addressesBlock( ( ctx && ctx.__addr ) || sampleAddressData(), p, brand );
				if ( ! body ) {
					return '';
				}
				break;

			case 'order_items':
				body = itemsTable( ( ctx && ctx.__items ) || sampleItems(), p, brand );
				if ( ! body ) {
					return '';
				}
				break;

			case 'order_totals':
				body = totalsTable( ( ctx && ctx.__totals ) || sampleTotals(), p, brand );
				if ( ! body ) {
					return '';
				}
				break;

			case 'payment_note':
				var gw = ctx && ctx.__payment ? ctx.__payment : '';
				var note = ( design_payments && gw && design_payments[ gw ] ) ? design_payments[ gw ] : '';

				if ( ! String( note ).replace( /<[^>]*>/g, '' ).trim() ) {
					return '';
				}

				var inner = '';
				if ( p.title ) {
					inner += '<div style="font-family:' + font + ';font-size:' + Math.max( 15, num( brand.base_size, 15 ) ) + 'px;font-weight:700;color:' + escAttr( brand.heading_color ) + ';margin-bottom:6px;">' + esc( tags( p.title, ctx ) ) + '</div>';
				}
				inner += '<div style="font-family:' + font + ';font-size:' + num( brand.base_size, 15 ) + 'px;line-height:1.6;color:' + escAttr( brand.text_color ) + ';">' + linkify( tags( note, ctx ), brand ) + '</div>';

				body = p.box
					? '<div style="border:1px solid ' + escAttr( brand.border_color ) + ';border-left:3px solid ' + escAttr( brand.accent ) + ';border-radius:6px;padding:12px 14px;">' + inner + '</div>'
					: inner;
				break;

			case 'payment_info':
				body = wooPart( ctx, 'payment_info' );

				if ( ! body ) {
					// Server ei ole veel vastanud või makselahendus ei lisa midagi.
					body = '<div style="' + escAttr( style( {
						'font-family': font,
						'font-size': num( brand.base_size, 15 ) + 'px',
						'line-height': '1.6',
						color: brand.muted_color,
						border: '1px dashed ' + brand.border_color,
						padding: '10px 14px',
					} ) ) + '">' + __( 'Payment instructions (for example bank transfer details) appear here in the real email, if the payment method sends them.', 'wonom-meilidisainer' ) + '</div>';
				}
				break;

			case 'customer_note':
				var noteText = ( ctx && typeof ctx.customer_note === 'string' ) ? ctx.customer_note.trim() : null;

				if ( noteText === '' ) {
					if ( p.hide_empty ) {
						return '';
					}
					noteText = __( '(no note)', 'wonom-meilidisainer' );
				}

				if ( noteText === null ) {
					noteText = __( 'Please leave it in the parcel locker.', 'wonom-meilidisainer' );
				}

				body = '<div style="' + escAttr( style( {
					'border-left': '3px solid ' + brand.accent,
					'background-color': '#00000008',
					padding: '10px 14px',
					'font-family': font,
					'font-size': num( brand.base_size, 15 ) + 'px',
					'line-height': '1.6',
					color: brand.text_color,
				} ) ) + '">' +
					( p.title ? '<strong style="color:' + escAttr( brand.heading_color ) + ';">' + esc( p.title ) + '</strong><br>' : '' ) +
					esc( noteText ).replace( /\n/g, '<br>' ) + '</div>';
				break;

			case 'order_meta':
				var metaK = metaKey( p.key );
				var real = orderField( ctx, metaK );
				var sample = real !== null ? real : ( metaK ? 'CC123456789EE' : '' );

				// Sama reegel nagu päris kirjas: tühi väli (või määramata võti)
				// peidab ploki ära, kui peitmine on sisse lülitatud.
				if ( ( real === '' || ! metaK ) && p.hide_empty ) {
					return '';
				}

				if ( ! sample ) {
					sample = '—';
				}

				var metaHref = p.link ? tags( String( p.link ).replace( /\{\{value\}\}/g, encodeURIComponent( sample ) ), ctx ) : '';
				var shown = metaHref
					? '<a href="' + escAttr( metaHref ) + '" style="color:' + escAttr( brand.accent ) + ';">' + esc( sample ) + '</a>'
					: esc( sample );
				cell[ 'text-align' ] = p.align;
				body = '<div style="' + escAttr( style( {
					'font-family': font,
					'font-size': num( brand.base_size, 15 ) + 'px',
					'line-height': '1.6',
					color: brand.text_color,
				} ) ) + '">' +
					( p.title ? '<strong style="color:' + escAttr( brand.heading_color ) + ';">' + esc( p.title ) + ':</strong> ' : '' ) +
					shown + '</div>';
				break;

			default:
				if ( ! extRenderers[ b.type ] ) {
					return '';
				}

				// Teise plugina plokk. Viga selle koodis ei tohi kanvast maha võtta.
				try {
					body = String( extRenderers[ b.type ]( p, brand, ctx, { esc: esc, escAttr: escAttr, style: style, tags: tags } ) || '' );
				} catch ( err ) {
					body = '';
				}

				if ( ! body ) {
					return '';
				}
		}

		return '<tr data-wmd-block="' + escAttr( b.id ) + '"><td style="' + escAttr( style( cell ) ) + '">' + body + '</td></tr>';
	}

	function blocks( list, brand, ctx, defaultColor ) {
		if ( ! list || ! list.length ) {
			return '';
		}
		var rows = '';
		list.forEach( function ( b ) {
			if ( b && b.type ) {
				rows += block( b, brand, ctx, defaultColor );
			}
		} );
		if ( ! rows ) {
			return '';
		}
		return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">' + rows + '</table>';
	}

	/**
	 * Brändi logo päise ülaosas. Renderdub ainult siis, kui logo on valitud.
	 */
	function logo( brand, ctx ) {
		if ( ! brand.logo_url ) {
			return '';
		}
		var width = num( brand.logo_width, 160 );
		var align = brand.logo_align || 'center';
		var margin = align === 'center' ? '0 auto' : ( align === 'right' ? '0 0 0 auto' : '0' );

		return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;">' +
			'<tr><td style="text-align:' + escAttr( align ) + ';padding:0 0 6px 0;">' +
			'<img src="' + escAttr( brand.logo_url ) + '" alt="' + escAttr( tags( '{{site_title}}', ctx ) ) + '" width="' + width + '" style="' + escAttr( style( {
				width: width + 'px',
				'max-width': '100%',
				height: 'auto',
				display: 'block',
				border: '0',
				margin: margin,
			} ) ) + '" /></td></tr></table>';
	}

	function sampleItems() {
		return [
			{ image: '', name: __( 'Cotton T-shirt', 'wonom-meilidisainer' ), url: '', sku: 'TS-100', meta: __( 'Size: M', 'wonom-meilidisainer' ), qty: '2', unit: '19,90 €', total: '39,80 €' },
			{ image: '', name: __( 'Wool scarf', 'wonom-meilidisainer' ), url: '', sku: 'SL-042', meta: __( 'Colour: grey', 'wonom-meilidisainer' ), qty: '1', unit: '42,60 €', total: '42,60 €' },
		];
	}

	function sampleTotals() {
		return [
			{ key: 'cart_subtotal', label: __( 'Subtotal:', 'wonom-meilidisainer' ), value: '82,40 €' },
			{ key: 'discount', label: __( 'Discount:', 'wonom-meilidisainer' ), value: '-8,00 €' },
			{ key: 'coupon_codes', label: __( 'Coupon code', 'wonom-meilidisainer' ), value: 'SEPT20' },
			{ key: 'shipping', label: __( 'Shipping:', 'wonom-meilidisainer' ), value: '5,00 €' },
			{ key: 'payment_method', label: __( 'Payment method:', 'wonom-meilidisainer' ), value: __( 'Bank transfer', 'wonom-meilidisainer' ) },
			{ key: 'order_total', label: __( 'Total:', 'wonom-meilidisainer' ), value: '79,40 €' },
		];
	}

	var RIGHT_COLS = [ 'qty', 'unit', 'total' ];

	function itemsTable( rows, p, brand ) {
		var cols = ( p.cols || [] ).filter( function ( c ) {
			return c.on;
		} );

		if ( ! cols.length || ! rows.length ) {
			return '';
		}

		var f = brand.font_family;
		var fs = num( brand.base_size, 15 );
		var border = p.lines === 'none' ? '' : '1px solid ' + brand.border_color;
		var grid = p.lines === 'grid';
		var cell = 'padding:10px 8px;font-family:' + f + ';font-size:' + fs + 'px;line-height:1.5;vertical-align:top;';
		// Sama märgistus mis PHP pool: klassid ja data-label on telefoni
		// meediapäringu jaoks (vt full() css ja WMD_Render::email_css).
		var out = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="wmd-items" style="width:100%;border-collapse:collapse;">';

		if ( p.header ) {
			out += '<thead><tr>';
			cols.forEach( function ( c ) {
				var s = cell + 'text-align:' + ( RIGHT_COLS.indexOf( c.key ) !== -1 ? 'right' : 'left' ) + ';font-weight:700;color:' + brand.heading_color + ';';
				if ( border ) {
					s += 'border-bottom:2px solid ' + brand.border_color + ';';
				}
				if ( grid && border ) {
					s += 'border:' + border + ';';
				}
				out += '<th style="' + escAttr( s ) + '">' + esc( c.label ) + '</th>';
			} );
			out += '</tr></thead>';
		}

		out += '<tbody>';

		rows.forEach( function ( row ) {
			out += '<tr>';
			cols.forEach( function ( c ) {
				var s = cell + 'text-align:' + ( RIGHT_COLS.indexOf( c.key ) !== -1 ? 'right' : 'left' ) + ';color:' + brand.text_color + ';';
				if ( border ) {
					s += grid ? 'border:' + border + ';' : 'border-bottom:' + border + ';';
				}
				var attrs = 'class="wmd-c-' + escAttr( c.key ) + '"';

				if ( [ 'sku', 'meta', 'qty', 'unit' ].indexOf( c.key ) !== -1 ) {
					attrs += ' data-label="' + escAttr( String( c.label ).replace( /<[^>]*>/g, '' ) ) + '"';
				}

				out += '<td ' + attrs + ' style="' + escAttr( s ) + '">' + itemCell( c.key, row, p, brand ) + '</td>';
			} );
			out += '</tr>';
		} );

		return out + '</tbody></table>';
	}

	function itemCell( key, row, p, brand ) {
		var value = row[ key ] === undefined ? '' : row[ key ];

		if ( key === 'image' ) {
			if ( ! value ) {
				return '<div style="width:' + num( p.img_size, 64 ) + 'px;height:' + num( p.img_size, 64 ) + 'px;background:' + brand.border_color + ';border-radius:4px;"></div>';
			}
			var w = num( p.img_size, 64 );
			return '<img src="' + escAttr( value ) + '" alt="" width="' + w + '" style="width:' + w + 'px;max-width:100%;height:auto;display:block;border:0;border-radius:4px;" />';
		}

		if ( key === 'name' ) {
			var name = esc( value );
			return ( p.link && row.url ) ? '<a href="' + escAttr( row.url ) + '" style="color:' + escAttr( brand.accent ) + ';text-decoration:none;">' + name + '</a>' : name;
		}

		if ( key === 'meta' ) {
			return value ? '<span style="font-size:' + Math.max( 11, num( brand.base_size, 15 ) - 2 ) + 'px;color:' + escAttr( brand.muted_color ) + ';">' + value + '</span>' : '&nbsp;';
		}

		// unit ja total tulevad WooCommerce'ilt juba HTML-ina.
		if ( key === 'unit' || key === 'total' ) {
			return value || '&nbsp;';
		}

		return esc( value );
	}

	function totalsTable( rows, p, brand ) {
		if ( ! rows.length ) {
			return '';
		}

		var wanted = {};
		( p.rows || [] ).forEach( function ( r ) {
			wanted[ r.key ] = r;
		} );

		// Sama järjestus mis PHP pool (WMD_Render::order_rows): ploki nooled
		// peavad kirjas midagi muutma, tundmatud read jäävad alles ja lõppsumma
		// jääb viimaseks.
		var byKey = {};
		rows.forEach( function ( row ) {
			( byKey[ row.key ] = byKey[ row.key ] || [] ).push( row );
		} );

		var ordered = [];
		var taken = {};
		var last = [];

		( p.rows || [] ).forEach( function ( r ) {
			if ( ! r.key || ! byKey[ r.key ] || taken[ r.key ] ) {
				return;
			}

			taken[ r.key ] = true;

			if ( r.key === 'order_total' ) {
				last = byKey[ r.key ];
				return;
			}

			ordered = ordered.concat( byKey[ r.key ] );
		} );

		rows.forEach( function ( row ) {
			if ( ! taken[ row.key ] ) {
				ordered.push( row );
			}
		} );

		rows = ordered.concat( last );

		var f = brand.font_family;
		var fs = num( brand.base_size, 15 );
		var border = p.lines === 'none' ? '' : '1px solid ' + brand.border_color;
		var table = p.align === 'right' ? 'width:60%;margin-left:auto;' : 'width:100%;';
		var out = '<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="wmd-totals" style="' + escAttr( table ) + 'border-collapse:collapse;">';

		rows.forEach( function ( row ) {
			var w = wanted[ row.key ];

			if ( w && ! w.on ) {
				return;
			}

			var label = ( w && w.label ) ? w.label : row.label;
			var last = row.key === 'order_total' && p.bold_total;
			var cell = 'padding:8px 8px;font-family:' + f + ';font-size:' + fs + 'px;line-height:1.5;';

			if ( border ) {
				cell += 'border-bottom:' + border + ';';
			}

			out += '<tr><th style="' + escAttr( cell + 'text-align:left;font-weight:' + ( last ? '700' : '600' ) + ';color:' + brand.heading_color + ';' ) + '">' +
				esc( String( label ).replace( /<[^>]*>/g, '' ) ) + '</th>' +
				'<td style="' + escAttr( cell + 'text-align:right;color:' + brand.text_color + ';font-weight:' + ( last ? '700' : '400' ) + ';' ) + '">' + row.value + '</td></tr>';
		} );

		return out + '</table>';
	}

	function sampleBody( brand ) {
		return sampleOrderTable( brand ) + sampleAddresses( brand );
	}

	/**
	 * Silt-väärtus andmekast. Peegeldab WMD_Render::details_block.
	 */
	function detailsBlock( p, brand, ctx ) {
		var cells = [];

		( p.rows || [] ).forEach( function ( row ) {
			var value = tags( row.value, ctx ).trim();

			if ( ! value && p.hide_empty ) {
				return;
			}

			var shown = esc( value || '—' );

			// Sama reegel mis PHP-s: kui link koosneb märgendist ja see jääb
			// tühjaks (nt {{montonio_tracking_link}}), on väärtus tavaline tekst.
			var href = ( row.link && value )
				? tags( String( row.link ).replace( /\{\{value\}\}/g, encodeURIComponent( value ) ), ctx ).trim()
				: '';

			if ( href ) {
				shown = '<a style="color:' + escAttr( brand.accent ) + ';">' + esc( value ) + '</a>';
			}

			cells.push( { label: row.label, value: shown } );
		} );

		if ( ! cells.length ) {
			return '';
		}

		var f = brand.font_family;
		var fs = num( brand.base_size, 15 );
		var labelCss = 'font-family:' + f + ';font-size:' + fs + 'px;font-weight:700;color:' + brand.heading_color + ';';
		var valCss = 'font-family:' + f + ';font-size:' + fs + 'px;line-height:1.6;color:' + brand.text_color + ';';
		var cols = String( p.cols ) === '2' ? 2 : 1;
		var width = cols === 2 ? '50%' : '100%';
		var rows = '';

		for ( var i = 0; i < cells.length; i += cols ) {
			rows += '<tr>';

			for ( var c = 0; c < cols; c++ ) {
				var cell = cells[ i + c ];
				var side = ( cols === 2 && c === 0 ) ? 'padding-right:12px;' : '';
				side += ( cols === 2 && c > 0 ) ? 'padding-left:12px;' : '';

				rows += '<td class="wmd-col" style="' + escAttr( 'vertical-align:top;width:' + width + ';padding-bottom:10px;' + side ) + '">';
				rows += cell
					? '<div style="' + escAttr( labelCss ) + '">' + esc( cell.label ) + '</div><div style="' + escAttr( valCss ) + '">' + cell.value + '</div>'
					: '&nbsp;';
				rows += '</td>';
			}

			rows += '</tr>';
		}

		var table = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;">' + rows + '</table>';

		return p.box
			? '<div style="border:1px solid ' + escAttr( brand.border_color ) + ';border-radius:6px;padding:14px;">' + table + '</div>'
			: table;
	}

	function sampleAddressData() {
		return {
			billing: __( 'Mary Smith<br/>12 High Street<br/>10123 London<br/>United Kingdom', 'wonom-meilidisainer' ),
			shipping: __( 'Kate Brown<br/>Market Square parcel locker<br/>10411 London', 'wonom-meilidisainer' ),
			phone: '+44 7700 900123',
			email: 'mary.smith@example.com',
			bill_name: 'Mary Smith',
			ship_name: 'Kate Brown',
			ship_phone: '+44 7700 900456',
			ship_email: 'kate.brown@example.com',
		};
	}

	/**
	 * Kas pakk läheb kellelegi teisele. Sama loogika mis PHP pool
	 * (WMD_Render::recipient_differs). Võrdleme nime ja telefoni, mitte tervet
	 * aadressi — pakiautomaat ei tee sama inimesest veel teist saajat.
	 *
	 * @param {Object} data Aadressiandmed.
	 * @return {boolean}
	 */
	function recipientDiffers( data ) {
		function name( v ) {
			return String( v || '' ).replace( /\s+/g, ' ' ).trim().toLowerCase();
		}

		var sn = name( data.ship_name );

		if ( sn && sn !== name( data.bill_name ) ) {
			return true;
		}

		var sp = String( data.ship_phone || '' ).trim();

		return !! sp && ! samePhone( sp, data.phone );
	}

	/**
	 * Kas kaks numbrit on sama number. Üks võib olla riigikoodiga, teine ilma.
	 *
	 * @param {string} a Esimene.
	 * @param {string} b Teine.
	 * @return {boolean}
	 */
	function samePhone( a, b ) {
		a = String( a || '' ).replace( /\D+/g, '' );
		b = String( b || '' ).replace( /\D+/g, '' );

		if ( ! a || ! b ) {
			return true;
		}

		var len = Math.min( 7, Math.min( a.length, b.length ) );

		return a.slice( -len ) === b.slice( -len );
	}

	/**
	 * Aadressiplokk meie enda kujundusega. Peegeldab WMD_Render::addresses_block.
	 */
	function addressesBlock( data, p, brand ) {
		var show = p.show || 'both';
		var f = brand.font_family;
		var fs = num( brand.base_size, 15 );
		var title = 'font-family:' + f + ';font-size:' + Math.max( 15, fs ) + 'px;font-weight:700;color:' + brand.heading_color + ';margin:0 0 6px 0;';
		var lines = 'font-family:' + f + ';font-size:' + fs + 'px;line-height:1.6;color:' + brand.text_color + ';';
		var cols = [];

		function plain( html ) {
			return String( html || '' ).replace( /<(?!\/?br\s*\/?)[^>]*>/gi, '' );
		}

		if ( show !== 'shipping' && plain( data.billing ).trim() ) {
			var b = '<div style="' + escAttr( title ) + '">' + esc( p.billing_title ) + '</div><div style="' + escAttr( lines ) + '">' + plain( data.billing );

			if ( p.contacts ) {
				if ( data.phone ) {
					b += '<br/>' + esc( data.phone );
				}
				if ( data.email ) {
					b += '<br/>' + esc( data.email );
				}
			}

			cols.push( b + '</div>' );
		}

		var differs = recipientDiffers( data );
		var shipOk = ( p.ship_when !== 'diff' ) || differs;

		if ( show !== 'billing' && shipOk && plain( data.shipping ).trim() ) {
			var sh = '<div style="' + escAttr( title ) + '">' + esc( p.shipping_title ) + '</div><div style="' + escAttr( lines ) + '">' + plain( data.shipping );
			var mode = p.ship_contacts || 'off';

			// Sama loogika mis PHP pool (WMD_Render::addresses_block).
			if ( mode === 'always' || ( mode === 'diff' && differs ) ) {
				var sphone = data.ship_phone || data.phone;
				var semail = data.ship_email || data.email;

				if ( sphone ) {
					sh += '<br/>' + esc( sphone );
				}
				if ( semail ) {
					sh += '<br/>' + esc( semail );
				}
			}

			cols.push( sh + '</div>' );
		}

		if ( ! cols.length ) {
			return '';
		}

		var box = p.box ? 'border:1px solid ' + brand.border_color + ';border-radius:6px;padding:12px 14px;' : '';
		var td = 'vertical-align:top;width:' + ( cols.length > 1 ? '50%' : '100%' ) + ';';
		var cells = '';

		cols.forEach( function ( col, i ) {
			var side = ( cols.length > 1 && i === 0 ) ? 'padding-right:12px;' : '';
			side += ( cols.length > 1 && i > 0 ) ? 'padding-left:12px;' : '';
			cells += '<td class="wmd-col" style="' + escAttr( td + side ) + '"><div style="' + escAttr( box ) + '">' + col + '</div></td>';
		} );

		return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;"><tr>' + cells + '</tr></table>';
	}

	function sampleAddresses( brand ) {
		var h2 = Math.max( 17, Math.round( num( brand.heading_size, 26 ) * 0.72 ) );
		return '<h2 style="font-family:' + brand.font_family + ';color:' + brand.heading_color + ';font-size:' + h2 + 'px;margin:22px 0 10px 0;line-height:1.3;">' + __( 'Billing address', 'wonom-meilidisainer' ) + '</h2>' +
			'<p style="font-family:' + brand.font_family + ';font-size:' + num( brand.base_size, 15 ) + 'px;color:' + brand.text_color + ';line-height:1.6;margin:0;">' + __( 'Mary Smith<br>12 High Street<br>10123 London<br>United Kingdom', 'wonom-meilidisainer' ) + '</p>';
	}

	function sampleOrderTable( brand ) {
		var b = brand.border_color;
		var h = brand.heading_color;
		var t = brand.text_color;
		var f = brand.font_family;
		var fs = num( brand.base_size, 15 );
		var h2 = Math.max( 17, Math.round( num( brand.heading_size, 26 ) * 0.72 ) );
		var cellCss = 'text-align:left;border:1px solid ' + b + ';padding:10px;font-family:' + f + ';font-size:' + fs + 'px;';

		function row( name, qty, price ) {
			return '<tr><td style="' + cellCss + 'color:' + t + ';">' + esc( name ) + '</td>' +
				'<td style="' + cellCss + 'color:' + t + ';">' + qty + '</td>' +
				'<td style="' + cellCss + 'color:' + t + ';">' + esc( price ) + '</td></tr>';
		}

		function foot( label, value ) {
			return '<tr><th style="' + cellCss + 'color:' + h + ';">' + esc( label ) + '</th>' +
				'<td colspan="2" style="' + cellCss + 'color:' + t + ';">' + value + '</td></tr>';
		}

		var out = '<h2 style="font-family:' + f + ';color:' + h + ';font-size:' + h2 + 'px;margin:22px 0 10px 0;line-height:1.3;">' + __( 'Order #1042', 'wonom-meilidisainer' ) + '</h2>';
		out += '<table cellspacing="0" cellpadding="6" border="1" style="width:100%;border-collapse:collapse;border-color:' + b + ';margin-bottom:16px;"><thead><tr>' +
			'<th style="' + cellCss + 'color:' + h + ';">Toode</th>' +
			'<th style="' + cellCss + 'color:' + h + ';">Kogus</th>' +
			'<th style="' + cellCss + 'color:' + h + ';">Hind</th>' +
			'</tr></thead><tbody>';
		out += row( __( 'Cotton T-shirt, M', 'wonom-meilidisainer' ), 2, '39,80 €' );
		out += row( __( 'Wool scarf', 'wonom-meilidisainer' ), 1, '42,60 €' );
		out += '</tbody><tfoot>';
		out += foot( 'Vahesumma:', '82,40 €' );
		out += foot( 'Tarne:', '5,00 €' );
		out += foot( 'Kokku:', '<strong>87,40 €</strong>' );
		out += '</tfoot></table>';

		return out;
	}

	/**
	 * Terve meil ühe HTML-stringina.
	 *
	 * @param {Object} design  Kujundus.
	 * @param {string} emailId Meili võti.
	 * @param {Object} ctx     Märgendite kontekst.
	 * @param {string} heading Pealkiri, kui kujundajas pole oma.
	 * @param {string} bodyHtml Sisuosa.
	 * @return {string} HTML.
	 */
	/**
	 * Kujundaja märgis WooCommerce'i ala ümber. Ainult kanvasel — päris meili
	 * see ei jõua, sest päris meili renderdab PHP.
	 */
	function wcMark( inner, brand ) {
		return '<div style="position:relative;margin:6px 0;padding:26px 10px 10px 10px;border:1px dashed #c2a561;border-radius:6px;background:#fffdf6;">' +
			'<div style="position:absolute;top:0;left:0;right:0;display:flex;gap:8px;align-items:center;justify-content:space-between;' +
			'padding:3px 8px;background:#f4e9cf;border-radius:5px 5px 0 0;font:600 11px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#6b5216;">' +
			'<span>' + esc( __( 'WooCommerce content — you cannot edit this here', 'wonom-meilidisainer' ) ) + '</span>' +
			'<button type="button" data-wmd-action="takeover" style="border:0;border-radius:4px;background:#6b5216;color:#fff;' +
			'font:600 11px/1 -apple-system,Segoe UI,Roboto,Arial,sans-serif;padding:4px 8px;cursor:pointer;">' + esc( __( 'Take over', 'wonom-meilidisainer' ) ) + '</button>' +
			'</div>' + inner + '</div>';
	}

	function full( design, emailId, ctx, heading, bodyHtml, opts ) {
		opts = opts || {};
		design_payments = design.payments || {};
		assetsUrl = opts.assetsUrl || assetsUrl;
		blockDefaults = opts.blockDefaults || blockDefaults;
		var brand = design.brand;
		var settings = ( design.emails && design.emails[ emailId ] ) || { heading: '', before: [], after: [] };
		var width = num( brand.width, 600 );
		var pad = num( brand.pad_x, 28 );
		var radius = num( brand.radius, 10 );
		var headBg = brand.header_bg || brand.body_bg;
		var title = settings.heading && settings.heading.trim() ? tags( settings.heading, ctx ) : ( heading || '' );
		var body = bodyHtml === undefined || bodyHtml === null ? sampleBody( brand ) : bodyHtml;

		// WooCommerce'i enda CSS peab tulema esimesena, meie oma kirjutab üle.
		var css = ( opts.extraCss || '' ) +
			'body{margin:0;padding:0;}' +
			'a{color:' + brand.accent + ';}' +
			'@media only screen and (max-width:620px){' +
			'.wmd-card{width:100% !important;}' +
			'.wmd-col{display:block !important;width:100% !important;padding:0 0 12px 0 !important;}' +
			'}' +
			// iOS Maili automaatlingid tabelites tavalise teksti moodi — sama
			// reegel mis WMD_Render::email_css. Kanvasel neid linke ei teki, aga
			// CSS on siin paarilisuse pärast.
			'@media screen{' +
			'.wmd-items a[x-apple-data-detectors],.wmd-totals a[x-apple-data-detectors]{color:inherit !important;text-decoration:none !important;font-size:inherit !important;font-family:inherit !important;font-weight:inherit !important;line-height:inherit !important;}' +
			'}' +
			// Toodete tabel virna, sama reegel mis WMD_Render::email_css. Siin ka
			// seepärast, et kanvas oleks õige juba enne, kui serveri CSS kohale jõuab.
			'@media only screen and (max-width:480px){' +
			'.wmd-items thead{display:none !important;}' +
			'.wmd-items,.wmd-items tbody,.wmd-items tr,.wmd-items td{display:block !important;width:auto !important;box-sizing:border-box !important;}' +
			'.wmd-items tr{overflow:hidden !important;padding:12px 0 12px 68px !important;border-bottom:1px solid ' + brand.border_color + ' !important;}' +
			'.wmd-items td{border:0 !important;padding:0 !important;text-align:left !important;}' +
			'.wmd-items td.wmd-c-image{float:left !important;width:56px !important;margin-left:-68px !important;}' +
			'.wmd-items td.wmd-c-image img,.wmd-items td.wmd-c-image div{width:56px !important;height:auto !important;}' +
			'.wmd-items td.wmd-c-name{padding-bottom:4px !important;}' +
			'.wmd-items td.wmd-c-sku,.wmd-items td.wmd-c-meta,.wmd-items td.wmd-c-qty,.wmd-items td.wmd-c-unit{display:inline-block !important;margin:2px 12px 0 0 !important;font-size:13px !important;color:' + brand.muted_color + ' !important;}' +
			'.wmd-items td.wmd-c-sku::before,.wmd-items td.wmd-c-meta::before,.wmd-items td.wmd-c-qty::before,.wmd-items td.wmd-c-unit::before{content:attr(data-label) ": ";}' +
			'.wmd-items td.wmd-c-total{float:right !important;margin-top:2px !important;font-weight:700 !important;}' +
			'}' +
			( brand.custom_css || '' );

		var out = '<!DOCTYPE html><html><head><meta charset="utf-8" />' +
			'<meta name="viewport" content="width=device-width, initial-scale=1.0" />' +
			'<style type="text/css">' + css + '</style></head>';

		out += '<body style="' + escAttr( style( {
			margin: '0',
			padding: '0',
			'background-color': brand.page_bg,
			'font-family': brand.font_family,
		} ) ) + '">';

		out += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="' + escAttr( style( {
			'background-color': brand.page_bg,
			width: '100%',
			margin: '0',
			padding: '24px 12px',
		} ) ) + '"><tr><td align="center" valign="top">';

		out += '<table role="presentation" width="' + width + '" cellpadding="0" cellspacing="0" border="0" class="wmd-card" style="' + escAttr( style( {
			width: width + 'px',
			'max-width': '100%',
			'background-color': brand.body_bg,
			'border-radius': radius + 'px',
			border: '1px solid ' + brand.border_color,
			overflow: 'hidden',
		} ) ) + '">';

		var headInner = logo( brand, ctx ) + blocks( design.header, brand, ctx );
		if ( headInner ) {
			out += '<tr data-wmd-zone="header"><td style="' + escAttr( style( {
				padding: pad + 'px ' + pad + 'px 0 ' + pad + 'px',
				'background-color': headBg,
			} ) ) + '">' + headInner + '</td></tr>';
		}

		out += '<tr><td style="' + escAttr( style( {
			padding: pad + 'px',
			'font-family': brand.font_family,
			'font-size': num( brand.base_size, 15 ) + 'px',
			'line-height': '1.6',
			color: brand.text_color,
		} ) ) + '">';

		if ( String( title ).trim() ) {
			out += '<h1 style="' + escAttr( style( {
				margin: '0 0 14px 0',
				padding: '0',
				'font-family': brand.font_family,
				'font-size': num( brand.heading_size, 26 ) + 'px',
				'line-height': '1.25',
				'font-weight': '700',
				color: brand.heading_color,
			} ) ) + '">' + esc( title ) + '</h1>';
		}

		// Sama reegel mis PHP-poolel WMD_Design::mode: täisrežiim kehtib ainult
		// siis, kui selles keeles on ka sisu — muidu jääks kiri tühjaks.
		var fullMode = 'full' === settings.mode && settings.body && settings.body.length;

		if ( fullMode ) {
			// Terve meil tuleb plokkidest — WooCommerce'i enda sisu ei renderdata.
			out += '<div data-wmd-zone="body">' + blocks( settings.body, brand, ctx ) + '</div>';

			// Poe meiliseadetes olev lisatekst läheb kirja lõppu ka täisrežiimis,
			// seega peab see olema kanvasel näha.
			var extra = ( ctx && ctx.__parts && ctx.__parts.additional ) || '';

			if ( extra ) {
				out += '<div class="wmd-wc-content" data-wmd-zone="additional" style="' + escAttr( style( {
					'font-family': brand.font_family,
					'font-size': num( brand.base_size, 15 ) + 'px',
					'line-height': '1.6',
					color: brand.text_color,
				} ) ) + '">' + extra + '</div>';
			}
		} else {
			var wc = '<div class="wmd-wc-content" data-wmd-zone="wc">' + body + '</div>';

			out += '<div data-wmd-zone="before">' + blocks( settings.before, brand, ctx ) + '</div>';
			out += opts.markWc ? wcMark( wc, brand ) : wc;
			out += '<div data-wmd-zone="after">' + blocks( settings.after, brand, ctx ) + '</div>';
		}

		out += '</td></tr></table>';

		if ( design.footer && design.footer.length ) {
			out += '<table role="presentation" width="' + width + '" cellpadding="0" cellspacing="0" border="0" class="wmd-card" style="' + escAttr( style( {
				width: width + 'px',
				'max-width': '100%',
			} ) ) + '"><tr data-wmd-zone="footer"><td style="' + escAttr( style( {
				padding: '18px ' + pad + 'px 4px ' + pad + 'px',
				'font-family': brand.font_family,
				'font-size': '13px',
				'line-height': '1.6',
				color: brand.muted_color,
			} ) ) + '">' + blocks( design.footer, brand, ctx, brand.muted_color ) + '</td></tr></table>';
		}

		out += '</td></tr></table></body></html>';

		return out;
	}

	/**
	 * Teise plugina ploki renderdaja kanvasel.
	 *
	 * @param {string}   type Ploki tüüp (sama mis filtris wmd_block_types).
	 * @param {Function} fn   ( props, brand, ctx, helpers ) => HTML. ctx.__ext
	 *                        on serveri filtri wmd_preview_data vastus.
	 */
	function registerBlock( type, fn ) {
		if ( typeof type === 'string' && typeof fn === 'function' ) {
			extRenderers[ type ] = fn;
		}
	}

	global.WMDRender = {
		full: full,
		blocks: blocks,
		sampleBody: sampleBody,
		tags: tags,
		esc: esc,
		registerBlock: registerBlock,
	};
}( window ) );
