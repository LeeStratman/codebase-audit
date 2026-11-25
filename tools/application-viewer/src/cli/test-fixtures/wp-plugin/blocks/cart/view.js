import apiFetch from '@wordpress/api-fetch';
import { loadStats } from './stats';

const cartId = document.body.dataset.cart;

apiFetch( { path: `/shop/v1/cart/${ cartId }` } );
apiFetch( { path: '/shop/v1/wishlist' } );
loadStats();
