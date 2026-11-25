<?php
/**
 * Plugin Name: Fixture Shop
 */
namespace Shop;

require_once __DIR__ . '/inc/class-cart.php';
require_once __DIR__ . '/inc/pricing/class-price.php';
require_once __DIR__ . '/inc/rest.php';
require_once __DIR__ . '/inc/notify/class-mailer.php';

const COMPONENTS = [ Notify\Mailer::class ];

function boot() {
	foreach ( COMPONENTS as $component ) {
		$component::register();
	}
	add_action( 'init', 'Shop\\register_cart' );
	add_shortcode( 'cart_total', [ Cart::class, 'render_total' ] );
}

function register_cart() {
	return new Cart();
}

boot();
