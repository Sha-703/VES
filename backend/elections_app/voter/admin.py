from django.contrib import admin
from django.contrib.admin.sites import AlreadyRegistered

from elections_app.models import Vote, Ballot


class VoteAdmin(admin.ModelAdmin):
    """Émargement uniquement : qui a voté et quand, jamais pour qui."""
    list_display = ('election', 'voter', 'timestamp')


class BallotAdmin(admin.ModelAdmin):
    """Bulletins anonymes (lecture seule : on ne doit pas pouvoir les modifier à la main)."""
    list_display = ('election', 'candidate', 'cast_hour')
    readonly_fields = ('election', 'candidate', 'cast_hour')

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


for model, model_admin in ((Vote, VoteAdmin), (Ballot, BallotAdmin)):
    try:
        admin.site.register(model, model_admin)
    except AlreadyRegistered:
        pass
