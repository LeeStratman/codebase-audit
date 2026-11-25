<?php
namespace Shop\Notify;

use Shop\Cart;

class Mailer {
	public static function register(): void {
		add_action( Cart::UPDATED, [ self::class, 'cart_updated' ] );
	}

	public static function cart_updated( $price ): void {
		wp_mail( get_option( 'admin_email' ), 'Cart updated', (string) $price );
	}
}
