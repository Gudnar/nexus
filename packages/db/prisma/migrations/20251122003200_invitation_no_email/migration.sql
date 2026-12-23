-- Usuarios sin correo: la invitación lleva el nombre y el usuario de acceso que el administrador definió, y se entrega como enlace
-- (en lugar de enviarse por correo). El correo de la cuenta es un marcador «usuario@sin-correo.invalid» que nunca recibe mensajes.
ALTER TABLE "invitation" ADD COLUMN "invitee_name" TEXT;
ALTER TABLE "invitation" ADD COLUMN "username" TEXT;
