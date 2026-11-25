import apiFetch from '@wordpress/api-fetch';

interface Stats { carts: number; }

export async function loadStats(): Promise< Stats > {
	return await apiFetch< Stats >( { path: '/shop/v1/stats' } );
}

interface Cart { total: number; }

function read< T >( path: string ): Promise< T > {
	return apiFetch< T >( { path } );
}

export function loadCart( id: number ): Promise< Cart > {
	return read< Cart >( `/shop/v1/cart/${ id }` );
}
