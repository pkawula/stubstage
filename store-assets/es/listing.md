# Stubstage listing

## Summary (max 132 characters, 129)
Decide qué responde tu API a continuación. Simula respuestas fetch y XHR en los sitios que elijas, en orden, lentas o con fallos.

## Description
Stubstage responde a las solicitudes de tu página con las respuestas que elijas. Prueba un servidor lento, un error, una lista vacía o un caso poco común en menos de un minuto, sin proxy, sin servidor y sin cambios en el código.

QUÉ PUEDES HACER
• Responder a una solicitud con tu propio estado, cabeceras y cuerpo
• Responder en orden: éxito la primera vez, un error la segunda y éxito otra vez después. O elegir una respuesta al azar
• Ralentizar una solicitud o hacer que falle: un error de red, un tiempo de espera agotado o una respuesta cortada
• Cambiar lo que se envía: editar el cuerpo de la solicitud antes de que llegue al servidor, o el estado y el cuerpo de la respuesta real antes de que la página los vea
• Redirigir solicitudes y añadir, cambiar o quitar cabeceras
• Agrupar mocks en escenas, como «El pago falla», y activar o desactivar una escena entera
• Ver en el registro qué mock respondió a cada solicitud y cuáles fueron al servidor real
• Convertir cualquier solicitud del registro en un mock con un clic
• Compartir mocks como archivos JSON simples, por ejemplo en git

PENSADO PARA NO ESTORBAR
• Funciona con fetch y XMLHttpRequest, también en la primera solicitud de la página
• Se activa sitio por sitio. Chrome te pregunta antes, y los demás sitios siguen desactivados
• Desactiva un sitio con un clic. El icono muestra cuántas solicitudes se simularon
• Funciona en un panel lateral junto a tu página, en modo claro y oscuro

PRIVADO POR DISEÑO
• Sin cuenta ni registro
• Sin rastreo ni analíticas
• Tus mocks se quedan en tu ordenador. Stubstage no tiene servidor propio y no nos envía nada
• La IA es opcional. Si la activas, los datos van al proveedor que elijas, solo cuando pulsas Enviar
• Sin código remoto

A TENER EN CUENTA
• Stubstage simula las solicitudes que hace la página. No simula páginas HTML completas ni solicitudes de web workers.
• Las redirecciones y los cambios de cabeceras usan las reglas del propio Chrome, así que Stubstage no siempre puede ver si Chrome las aplicó. También pueden afectar a solicitudes de workers, streams de eventos en vivo y redirecciones del servidor.

Gratis. Sitio web y documentación: https://stubstage.com
