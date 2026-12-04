import { useEffect } from "react";
import { useTurno } from "../../context/TurnoContext";

// El turno de la caja es el de toda la app (TurnoContext): el mismo que muestra la barra
// superior. Lo único propio de la caja es pedir la apertura apenas se entra sin turno, o
// apenas se cierra o se pierde (cerrado en otra ventana).
export function useCobroSession() {
    const turno = useTurno();
    const { checkingSession, cashSession, setShowApertura, habilitado } = turno;

    useEffect(() => {
        if (habilitado && !checkingSession && !cashSession) setShowApertura(true);
    }, [habilitado, checkingSession, cashSession, setShowApertura]);

    // Al salir de la caja, la apertura que ella pidió no persigue al usuario a otra pantalla.
    useEffect(() => () => setShowApertura(false), [setShowApertura]);

    return turno;
}
