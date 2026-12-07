// src/constants/icons.js
import React from "react";

export const TAB_ICONS = {
    Dashboard: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M4 5a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v2a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zm0 7a1 1 0 011-1h4a1 1 0 011 1v5a1 1 0 01-1 1h-4a1 1 0 01-1-1v-5zm-10 2a1 1 0 011-1h4a1 1 0 011 1v3a1 1 0 01-1 1H5a1 1 0 01-1-1v-3z"
            />
        </svg>
    ),
    Cobro: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.293 2.293c-.63.63-.184 1.707.707 1.707H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z"
            />
        </svg>
    ),
    "Catálogo": (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4"
            />
        </svg>
    ),
    Clientes: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"
            />
        </svg>
    ),
    Inventario: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"
            />
        </svg>
    ),
    Compras: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z"
            />
        </svg>
    ),
    // Una lámina con su corte: el rectángulo y la línea por donde se pica.
    "Fábrica": (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M4 5a1 1 0 011-1h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm0 9h9V4m0 10v6"
            />
        </svg>
    ),
    // Una bolsa de compra: lo que el cliente pidió desde el catálogo.
    Pedidos: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M6 7h12l-1 12.2a2 2 0 01-2 1.8H9a2 2 0 01-2-1.8L6 7zm3 3V6a3 3 0 016 0v4"
            />
        </svg>
    ),
    // Cuatro mesas vistas desde arriba.
    Mesas: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M4 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-4zm10 0a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z"
            />
        </svg>
    ),
    // Un gorro de cocinero.
    Cocina: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M7 14a4 4 0 01-.9-7.9A5 5 0 0112 3a5 5 0 015.9 3.1A4 4 0 0117 14M7 14v5a1 1 0 001 1h8a1 1 0 001-1v-5M7 17h10"
            />
        </svg>
    ),
    // Un calendario con un reloj: las citas.
    Agenda: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M8 3v3m8-3v3M4.5 9.5h15M11 20H6a2 2 0 01-2-2V7a2 2 0 012-2h12a2 2 0 012 2v4M17 13.5a3.5 3.5 0 110 7 3.5 3.5 0 010-7zm0 1.8V17l1.2.8"
            />
        </svg>
    ),
    // Un punto de mapa sobre una ruta: el cobrador recorre su sector.
    Cobranza: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M12 21s-6-5.3-6-10a6 6 0 1112 0c0 4.7-6 10-6 10zM12 13a2 2 0 100-4 2 2 0 000 4zM4 21h3m10 0h3"
            />
        </svg>
    ),
    // Una persona con un porcentaje: lo que gana cada vendedor.
    Comisiones: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M9.5 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3 20a6.5 6.5 0 0110.5-5.1M20.5 13.5l-5 6.5M15.8 14.2h.01M20.2 19.3h.01"
            />
        </svg>
    ),
    // Una mano que recibe una moneda: la propina.
    Propinas: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M15 8.5a3 3 0 11-6 0 3 3 0 016 0zM3 15.5h3l3.5 1.5h4.5a1.5 1.5 0 000-3H11m-8 6h3l5 1.5 9-4.5a1.5 1.5 0 00-1.5-2.6L15.5 16"
            />
        </svg>
    ),
    // Un sobre de pago con una persona: lo que se le paga a cada trabajador.
    "Nómina": (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M3 7.5A1.5 1.5 0 014.5 6h15A1.5 1.5 0 0121 7.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 16.5v-9zM9 11.5a2 2 0 100-4 2 2 0 000 4zM5.5 15.5a3.5 3.5 0 017 0M15 10h3M15 13h3"
            />
        </svg>
    ),
    // Un libro de recetas abierto.
    Recetas: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M12 6.5C10.5 5.2 8.3 4.5 6 4.5c-.7 0-1.4.1-2 .2v13.6c.6-.1 1.3-.2 2-.2 2.3 0 4.5.7 6 2m0-13.6c1.5-1.3 3.7-2 6-2 .7 0 1.4.1 2 .2v13.6c-.6-.1-1.3-.2-2-.2-2.3 0-4.5.7-6 2m0-13.6v13.6M7 9h2.5M7 12h2.5M14.5 9H17"
            />
        </svg>
    ),
    Contabilidad: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
            />
        </svg>
    ),
    Reportes: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
            />
        </svg>
    ),
    Empleados: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"
            />
        </svg>
    ),
    Empresas: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"
            />
        </svg>
    ),
    Monedas: (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M3 10h18M7 15h1m4 0h1m-7 4h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
            />
        </svg>
    ),
    "Configuración": (cls = "w-5 h-5") => (
        <svg className={cls} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
            />
            <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.8}
                d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
            />
        </svg>
    ),
};
